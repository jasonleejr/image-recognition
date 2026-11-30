"""
我們自己的物件偵測模型：從零訓練，不載入任何別人訓練好的權重；資料用 Google 公開的 Open Images。

做法參考 CenterNet（Zhou 等人 2019，"Objects as Points"）：每個物體用它的中心點表示，模型輸出
「每一類的中心點熱度圖」以及每個位置的框寬高與位移。解碼不需要 NMS，在瀏覽器裡幾行 JavaScript 就能還原成框。
骨幹是自己設計的小型倒殘差網路（MobileNetV2 式的積木），所有權重隨機初始化。

用法：
  python detector.py prepare --out data --split validation --classes Person Car Dog --max-images 300
  python detector.py train   --data data --out runs/a --size 256 --epochs 30
  python detector.py export  --run runs/a            # 輸出 model.onnx（已含 sigmoid 與 3×3 峰值篩選）
"""
import argparse
import csv
import io
import json
import math
import os
import random
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from PIL import Image

CLASSES_URL = 'https://storage.googleapis.com/openimages/v7/oidv7-class-descriptions-boxable.csv'
BOXES_URL = {
    'train': 'https://storage.googleapis.com/openimages/v6/oidv6-train-annotations-bbox.csv',
    'validation': 'https://storage.googleapis.com/openimages/v5/validation-annotations-bbox.csv',
    'test': 'https://storage.googleapis.com/openimages/v5/test-annotations-bbox.csv',
}
# 類別的上下層（例如 Person 底下有 Man、Woman、Boy、Girl）：驗證集裡超過一半的人被標成這些子類別
HIERARCHY_URL = 'https://storage.googleapis.com/openimages/2018_04/bbox_labels_600_hierarchy.json'
# 人工確認過「有／沒有」的影像層級標籤：沒確認過的類別，影像裡就算有也可能沒畫框
LABELS_URL = {
    'train': 'https://storage.googleapis.com/openimages/v5/train-annotations-human-imagelabels-boxable.csv',
    'validation': 'https://storage.googleapis.com/openimages/v5/validation-annotations-human-imagelabels-boxable.csv',
    'test': 'https://storage.googleapis.com/openimages/v5/test-annotations-human-imagelabels-boxable.csv',
}
IMAGE_URL = 'https://open-images-dataset.s3.amazonaws.com/{split}/{image_id}.jpg'
STORE_SIDE = 512  # 下載後縮到最長邊 512 再存，省空間
STRIDE = 8  # 輸出的熱度圖是輸入的 1/8
PAD_GRAY = (114, 114, 114)


# ---------------------------------------------------------------- 資料準備
def fetch(url, path):
    if not os.path.exists(path):
        tmp = f'{path}.part'
        urllib.request.urlretrieve(url, tmp)
        os.replace(tmp, path)
    return path


def class_ids(cache, names):
    """類別名稱（不分大小寫）→ Open Images 的代號（MID）。"""
    table = {}
    with open(fetch(CLASSES_URL, os.path.join(cache, 'classes.csv')), encoding='utf-8') as f:
        for row in csv.reader(f):
            if len(row) == 2:
                table[row[1].lower()] = row[0]
    missing = [n for n in names if n.lower() not in table]
    if missing:
        raise SystemExit(f'Open Images 沒有這些類別：{missing}')
    return [table[n.lower()] for n in names]


def label_map(tree, mids):
    """{Open Images 代號: 我們的類別編號}：每個指定類別連同它所有的子類別（Subcategory，不含 Part）都算成它；
    子類別自己也被指定時，以子類別為準。"""
    index = {mid: i for i, mid in enumerate(mids)}
    table = {}

    def walk(node, owner):
        mid = node['LabelName']
        owner = index.get(mid, owner)
        if owner is not None:
            table.setdefault(mid, owner)
        for child in node.get('Subcategory', []):
            walk(child, owner)

    walk(tree, None)
    table.update(index)
    return table


def load_label_map(cache, names):
    with open(fetch(HIERARCHY_URL, os.path.join(cache, 'hierarchy.json')), encoding='utf-8') as f:
        return label_map(json.load(f), class_ids(cache, names))


def collect_boxes(csv_path, table):
    """讀框的標註檔。回傳 (一般框, 「一群東西」的框)，都是 {影像代號: [[x1,y1,x2,y2,類別], ...]}（0～1）。"""
    boxes, groups = {}, {}
    with open(csv_path, encoding='utf-8') as f:
        for row in csv.DictReader(f):
            cls = table.get(row['LabelName'])
            if cls is None:
                continue
            box = [float(row['XMin']), float(row['YMin']), float(row['XMax']), float(row['YMax']), cls]
            (groups if row['IsGroupOf'] == '1' else boxes).setdefault(row['ImageID'], []).append(box)
    return boxes, groups


def collect_known(csv_path, table, mids, image_ids):
    """每張影像裡「人工確認過有或沒有」的類別。子類別確認「有」也算母類別確認過；
    確認「沒有」只算類別本身（沒有 Man 不代表沒有 Person）。"""
    exact = set(mids)
    known = {}
    with open(csv_path, encoding='utf-8') as f:
        for row in csv.DictReader(f):
            cls = table.get(row['LabelName'])
            if cls is None or row['ImageID'] not in image_ids:
                continue
            if row['Confidence'] == '1' or row['LabelName'] in exact:
                known.setdefault(row['ImageID'], set()).add(cls)
    return {k: sorted(v) for k, v in known.items()}


def pick_balanced(images, num_classes, max_images, seed):
    """每一類平均分配名額，避免「人」這種很多的類別佔滿。"""
    rng = random.Random(seed)
    by_class = [[] for _ in range(num_classes)]
    for image_id, boxes in images.items():
        for cls in {int(b[4]) for b in boxes}:
            by_class[cls].append(image_id)
    quota = max(1, max_images // num_classes)
    chosen = set()
    for ids in by_class:
        rng.shuffle(ids)
        chosen.update(ids[:quota])
    return sorted(chosen)


def download_image(split, image_id, folder):
    path = os.path.join(folder, f'{image_id}.jpg')
    if os.path.exists(path):
        return True
    try:
        with urllib.request.urlopen(IMAGE_URL.format(split=split, image_id=image_id), timeout=30) as response:
            image = Image.open(io.BytesIO(response.read())).convert('RGB')
        image.thumbnail((STORE_SIDE, STORE_SIDE))
        image.save(path, quality=90)
        return True
    except Exception:  # 少數影像已經下架，略過即可
        return False


def prepare(args):
    os.makedirs(os.path.join(args.out, 'images'), exist_ok=True)
    mids = class_ids(args.out, args.classes)
    table = load_label_map(args.out, args.classes)
    boxes, groups = collect_boxes(fetch(BOXES_URL[args.split], os.path.join(args.out, f'{args.split}-boxes.csv')), table)
    chosen = pick_balanced(boxes, len(mids), args.max_images, args.seed)
    labels_csv = fetch(LABELS_URL[args.split], os.path.join(args.out, f'{args.split}-labels.csv'))
    known = collect_known(labels_csv, table, mids, set(chosen))
    folder = os.path.join(args.out, 'images')
    with ThreadPoolExecutor(args.threads) as pool:
        ok = list(pool.map(lambda i: download_image(args.split, i, folder), chosen))
    kept = []
    for image_id, good in zip(chosen, ok):
        if not good:
            continue
        own, crowd = boxes[image_id], groups.get(image_id, [])
        checked = {int(b[4]) for b in own + crowd} | set(known.get(image_id, []))
        kept.append({'id': image_id, 'boxes': own, 'groups': crowd, 'known': sorted(checked)})
    with open(os.path.join(args.out, 'annotations.json'), 'w', encoding='utf-8') as f:
        json.dump({'classes': args.classes, 'split': args.split, 'images': kept}, f)
    print(f'{len(kept)} 張影像、{sum(len(k["boxes"]) for k in kept)} 個框、{sum(len(k["groups"]) for k in kept)} 個群組框、'
          f'{len(mids)} 類；每張平均確認過 {np.mean([len(k["known"]) for k in kept]):.1f} 類', flush=True)


# ---------------------------------------------------------------- 前處理與標註編碼（純 numpy，有測試）
def letterbox(image, boxes, size, rng=None):
    """
    等比例縮放後放進 size×size 的灰底畫布（訓練時隨機縮放、位移、左右翻轉）。
    boxes：N×4（0～1 的 x1,y1,x2,y2）→ 回傳畫布上的像素座標，以及留下的框的索引。
    """
    w, h = image.size
    scale = size / max(w, h) * (rng.uniform(0.6, 1.25) if rng else 1.0)
    nw, nh = max(1, round(w * scale)), max(1, round(h * scale))
    if rng:
        dx = int(rng.integers(min(0, size - nw), max(0, size - nw) + 1))
        dy = int(rng.integers(min(0, size - nh), max(0, size - nh) + 1))
    else:
        dx, dy = (size - nw) // 2, (size - nh) // 2
    canvas = Image.new('RGB', (size, size), PAD_GRAY)
    canvas.paste(image.resize((nw, nh), Image.BILINEAR), (dx, dy))
    px = boxes * np.array([nw, nh, nw, nh], np.float32) + np.array([dx, dy, dx, dy], np.float32)
    clipped = np.clip(px, 0, size)
    area = (px[:, 2] - px[:, 0]) * (px[:, 3] - px[:, 1])
    kept_area = (clipped[:, 2] - clipped[:, 0]) * (clipped[:, 3] - clipped[:, 1])
    keep = np.where((clipped[:, 2] - clipped[:, 0] >= 2) & (clipped[:, 3] - clipped[:, 1] >= 2) & (kept_area >= 0.3 * np.maximum(area, 1e-6)))[0]
    clipped = clipped[keep]
    if rng is not None and rng.random() < 0.5:
        canvas = canvas.transpose(Image.FLIP_LEFT_RIGHT)
        clipped = np.stack([size - clipped[:, 2], clipped[:, 1], size - clipped[:, 0], clipped[:, 3]], 1)
    return canvas, clipped.astype(np.float32), keep


def gaussian_radius(h, w, min_overlap=0.7):
    """CenterNet 的高斯半徑：中心點偏移這麼多時，框與真正的框仍有 min_overlap 的重疊。"""
    a1, b1, c1 = 1, h + w, w * h * (1 - min_overlap) / (1 + min_overlap)
    r1 = (b1 + math.sqrt(b1 ** 2 - 4 * a1 * c1)) / 2
    a2, b2, c2 = 4, 2 * (h + w), (1 - min_overlap) * w * h
    r2 = (b2 + math.sqrt(b2 ** 2 - 4 * a2 * c2)) / 2
    a3, b3, c3 = 4 * min_overlap, -2 * min_overlap * (h + w), (min_overlap - 1) * w * h
    r3 = (b3 + math.sqrt(b3 ** 2 - 4 * a3 * c3)) / 2
    return min(r1, r2, r3)


def draw_gaussian(heatmap, x, y, radius):
    diameter = 2 * radius + 1
    sigma = diameter / 6
    ys, xs = np.ogrid[-radius:radius + 1, -radius:radius + 1]
    g = np.exp(-(xs * xs + ys * ys) / (2 * sigma * sigma))
    H, W = heatmap.shape
    left, right = min(x, radius), min(W - x, radius + 1)
    top, bottom = min(y, radius), min(H - y, radius + 1)
    region = heatmap[y - top:y + bottom, x - left:x + right]
    np.maximum(region, g[radius - top:radius + bottom, radius - left:radius + right], out=region)


def encode(boxes, labels, num_classes, size):
    """框（畫布像素）→ 訓練目標：熱度圖 C×H×W、框寬高與位移 4×H×W（以輸出格為單位）、中心點遮罩 H×W。"""
    H = W = size // STRIDE
    heat = np.zeros((num_classes, H, W), np.float32)
    reg = np.zeros((4, H, W), np.float32)
    mask = np.zeros((H, W), np.float32)
    for (x1, y1, x2, y2), cls in zip(boxes, labels):
        w, h = (x2 - x1) / STRIDE, (y2 - y1) / STRIDE
        cx, cy = (x1 + x2) / 2 / STRIDE, (y1 + y2) / 2 / STRIDE
        ix, iy = min(int(cx), W - 1), min(int(cy), H - 1)
        draw_gaussian(heat[int(cls)], ix, iy, max(0, int(gaussian_radius(h, w))))
        reg[:, iy, ix] = (w, h, cx - ix, cy - iy)
        mask[iy, ix] = 1
    return heat, reg, mask


def negative_weight(groups, group_labels, known, num_classes, size):
    """熱度圖上「猜錯要不要罰」：一群東西的框裡面不罰該類別；這張影像沒人確認過的類別整張都不罰。
    groups 是畫布像素座標 N×4；known 為 None 表示全部類別都確認過。回傳 uint8 的 C×H×W（1 = 罰）。"""
    H = W = size // STRIDE
    weight = np.ones((num_classes, H, W), np.uint8)
    if known is not None:
        weight[[c for c in range(num_classes) if c not in set(known)]] = 0
    for (x1, y1, x2, y2), cls in zip(groups, group_labels):
        c0, r0 = int(x1 // STRIDE), int(y1 // STRIDE)
        c1, r1 = int(math.ceil(x2 / STRIDE)), int(math.ceil(y2 / STRIDE))
        weight[int(cls), max(0, r0):min(H, r1), max(0, c0):min(W, c1)] = 0
    return weight


def decode(heat, reg, top_k=100, threshold=0.05):
    """模型輸出（熱度圖已經做完 sigmoid 與峰值篩選）→ [(類別, 分數, x1, y1, x2, y2)]，座標是輸入畫布的像素。"""
    C, H, W = heat.shape
    flat = heat.reshape(-1)
    k = min(top_k, flat.size)
    idx = np.argpartition(-flat, k - 1)[:k]
    idx = idx[flat[idx] >= threshold]
    idx = idx[np.argsort(-flat[idx])]
    cls, pix = idx // (H * W), idx % (H * W)
    y, x = pix // W, pix % W
    w, h, ox, oy = reg[0, y, x], reg[1, y, x], reg[2, y, x], reg[3, y, x]
    cx, cy = (x + ox) * STRIDE, (y + oy) * STRIDE
    w, h = np.maximum(w, 0) * STRIDE, np.maximum(h, 0) * STRIDE
    return [(int(c), float(s), float(a), float(b), float(d), float(e))
            for c, s, a, b, d, e in zip(cls, flat[idx], cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2)]


def iou(box, others):
    x1 = np.maximum(box[0], others[:, 0]); y1 = np.maximum(box[1], others[:, 1])
    x2 = np.minimum(box[2], others[:, 2]); y2 = np.minimum(box[3], others[:, 3])
    inter = np.clip(x2 - x1, 0, None) * np.clip(y2 - y1, 0, None)
    union = (box[2] - box[0]) * (box[3] - box[1]) + (others[:, 2] - others[:, 0]) * (others[:, 3] - others[:, 1]) - inter
    return inter / np.maximum(union, 1e-9)


def inside_ratio(box, others):
    """框有多少比例落在其他框裡面（交集 ÷ 自己的面積）。"""
    x1 = np.maximum(box[0], others[:, 0]); y1 = np.maximum(box[1], others[:, 1])
    x2 = np.minimum(box[2], others[:, 2]); y2 = np.minimum(box[3], others[:, 3])
    inter = np.clip(x2 - x1, 0, None) * np.clip(y2 - y1, 0, None)
    return inter / max((box[2] - box[0]) * (box[3] - box[1]), 1e-9)


def average_precision(detections, truths, threshold=0.5, groups=None):
    """一個類別的 AP（全點內插，VOC 2010 之後的算法）。detections：[(影像, 分數, 框)]；truths：{影像: N×4}。
    groups：{影像: N×4}「一群東西」的框；沒對中一般框、但有一半以上落在群組框裡的偵測不算對也不算錯（Open Images 的規則）。"""
    total = sum(len(v) for v in truths.values())
    if total == 0:
        return None
    used = {k: np.zeros(len(v), bool) for k, v in truths.items()}
    groups = groups or {}
    hits = []
    for image, _, box in sorted(detections, key=lambda d: -d[1]):
        box = np.asarray(box, np.float32)
        gt = truths.get(image)
        good = False
        if gt is not None and len(gt):
            overlaps = iou(box, gt)
            j = int(np.argmax(overlaps))
            good = overlaps[j] >= threshold and not used[image][j]
            if good:
                used[image][j] = True
        crowd = groups.get(image)
        if not good and crowd is not None and len(crowd) and inside_ratio(box, crowd).max() >= 0.5:
            continue
        hits.append(int(good))
    tp = np.cumsum(hits)
    recall = np.concatenate([[0], tp / total, [1]])
    precision = np.concatenate([[0], tp / np.maximum(np.arange(1, len(hits) + 1), 1), [0]])
    for i in range(len(precision) - 2, -1, -1):
        precision[i] = max(precision[i], precision[i + 1])
    steps = np.where(recall[1:] != recall[:-1])[0]
    return float(np.sum((recall[steps + 1] - recall[steps]) * precision[steps + 1]))


# ---------------------------------------------------------------- 模型（需要 PyTorch）
def build_model(num_classes, width=1.0):
    import torch
    from torch import nn

    def ch(c):
        return max(8, int(round(c * width / 8)) * 8)

    def conv_bn(cin, cout, k=3, s=1, groups=1, act=True):
        layers = [nn.Conv2d(cin, cout, k, s, k // 2, groups=groups, bias=False), nn.BatchNorm2d(cout)]
        return nn.Sequential(*layers, nn.ReLU(inplace=True)) if act else nn.Sequential(*layers)

    class Inverted(nn.Module):
        """倒殘差積木：1×1 展開 → 3×3 逐通道 → 1×1 壓回；步長 1 且通道相同時加上捷徑。"""
        def __init__(self, cin, cout, stride, expand=4):
            super().__init__()
            hidden = cin * expand
            self.residual = stride == 1 and cin == cout
            self.block = nn.Sequential(conv_bn(cin, hidden, 1), conv_bn(hidden, hidden, 3, stride, hidden), conv_bn(hidden, cout, 1, act=False))

        def forward(self, x):
            y = self.block(x)
            return x + y if self.residual else y

    class Detector(nn.Module):
        # (輸出通道, 重複次數, 步長)：輸出分別在 1/4、1/8、1/16、1/16、1/32
        STAGES = [(24, 2, 2), (40, 3, 2), (80, 3, 2), (112, 2, 1), (160, 2, 2)]

        def __init__(self):
            super().__init__()
            self.stem = conv_bn(3, ch(16), 3, 2)
            stages, cin = [], ch(16)
            for cout, repeat, stride in self.STAGES:
                blocks = [Inverted(cin if i == 0 else ch(cout), ch(cout), stride if i == 0 else 1) for i in range(repeat)]
                stages.append(nn.Sequential(*blocks))
                cin = ch(cout)
            self.stages = nn.ModuleList(stages)
            neck = ch(96)
            self.lat8, self.lat16, self.lat32 = conv_bn(ch(40), neck, 1), conv_bn(ch(112), neck, 1), conv_bn(ch(160), neck, 1)
            self.smooth = nn.Sequential(conv_bn(neck, neck, 3, groups=neck), conv_bn(neck, neck, 1),
                                        conv_bn(neck, neck, 3, groups=neck), conv_bn(neck, neck, 1))
            self.heat = nn.Conv2d(neck, num_classes, 1)
            self.reg = nn.Conv2d(neck, 4, 1)
            nn.init.constant_(self.heat.bias, -2.19)  # 一開始每一點都猜「不是中心」（機率約 0.1）

        def forward(self, x):
            x = self.stem((x - 0.45) / 0.25)
            feats = []
            for stage in self.stages:
                x = stage(x)
                feats.append(x)
            up = nn.functional.interpolate
            p16 = self.lat16(feats[3]) + up(self.lat32(feats[4]), scale_factor=2, mode='nearest')
            p8 = self.lat8(feats[1]) + up(p16, scale_factor=2, mode='nearest')
            f = self.smooth(p8)
            return self.heat(f), self.reg(f)

    model = Detector()
    model.num_classes = num_classes
    model.width = width
    return model


def losses(heat_logits, reg, heat_gt, reg_gt, mask, weight=None):
    """CenterNet 的焦點損失（熱度圖）＋ 中心點上的 L1（框寬高 0.1 倍、位移 1 倍）。
    weight（B×C×H×W，0 或 1）：0 的位置猜錯不罰，用在一群東西的框裡和沒人確認過的類別。"""
    import torch
    pred = torch.sigmoid(heat_logits.float()).clamp(1e-4, 1 - 1e-4)
    pos = heat_gt.eq(1).float()
    pos_loss = torch.log(pred) * (1 - pred) ** 2 * pos
    neg_loss = torch.log(1 - pred) * pred ** 2 * (1 - heat_gt) ** 4 * (1 - pos)
    if weight is not None:
        neg_loss = neg_loss * weight.float()
    count = pos.sum().clamp(min=1)
    heat_loss = -(pos_loss.sum() + neg_loss.sum()) / count
    m = mask.unsqueeze(1)
    diff = (reg.float() - reg_gt).abs() * m
    norm = mask.sum().clamp(min=1)
    return heat_loss, 0.1 * diff[:, :2].sum() / norm + diff[:, 2:].sum() / norm


def peaks(heat_logits):
    """sigmoid 後只留下 3×3 範圍內的最大值（就是每個物體的中心點），其他設成 0。"""
    import torch
    heat = torch.sigmoid(heat_logits)
    return heat * (torch.nn.functional.max_pool2d(heat, 3, 1, 1) == heat).float()


def web_outputs(heat_logits, reg):
    """
    換成網站解碼程式（js/core/detr.js，原本給 D-FINE 用）的格式：熱度圖的每個位置當成一個候選框。
    logits：[B, H×W, 類別數]，峰值以外的位置壓到幾乎 0 分；pred_boxes：[B, H×W, 4]，相對於輸入的 0～1 中心點與寬高。
    網格座標用 cumsum 算，匯出 ONNX 時輸入的長寬可以任意（32 的倍數）。
    """
    import torch
    heat = peaks(heat_logits).clamp(1e-6, 1 - 1e-6)
    logits = torch.log(heat) - torch.log1p(-heat)
    ones = torch.ones_like(reg[:, :1])
    xs, ys = torch.cumsum(ones, dim=3) - 1, torch.cumsum(ones, dim=2) - 1
    cols, rows = ones.sum(dim=3, keepdim=True), ones.sum(dim=2, keepdim=True)
    boxes = torch.cat([(xs + reg[:, 2:3]) / cols, (ys + reg[:, 3:4]) / rows,
                       torch.relu(reg[:, 0:1]) / cols, torch.relu(reg[:, 1:2]) / rows], dim=1)
    return logits.flatten(2).transpose(1, 2), boxes.flatten(2).transpose(1, 2)


# ---------------------------------------------------------------- 訓練
def load_items(data):
    with open(os.path.join(data, 'annotations.json'), encoding='utf-8') as f:
        meta = json.load(f)
    return meta['classes'], meta['images']


def make_dataset(data, items, num_classes, size, train, ignore_unchecked=False):
    """ignore_unchecked：沒人確認過的類別猜錯也不罰（預設關閉：每張平均只確認過約 2 類，全關會少掉大部分「這不是 X」的訓練訊號）。"""
    import torch

    class Boxes(torch.utils.data.Dataset):
        def __len__(self):
            return len(items)

        def __getitem__(self, i):
            item = items[i]
            image = Image.open(os.path.join(data, 'images', f'{item["id"]}.jpg')).convert('RGB')
            rng = np.random.default_rng() if train else None
            canvas, own, crowd = place_boxes(image, item, size, rng)
            heat, reg, mask = encode(own[0], own[1], num_classes, size)
            weight = negative_weight(crowd[0], crowd[1], item.get('known') if ignore_unchecked else None, num_classes, size)
            x = torch.from_numpy(np.asarray(canvas, np.float32) / 255).permute(2, 0, 1)
            return x, torch.from_numpy(heat), torch.from_numpy(reg), torch.from_numpy(mask), torch.from_numpy(weight), i

    return Boxes()


def place_boxes(image, item, size, rng=None):
    """一般框和群組框一起做同樣的縮放／位移／翻轉。回傳 (畫布, (一般框, 類別), (群組框, 類別))。"""
    own = np.array(item['boxes'], np.float32).reshape(-1, 5)
    both = np.concatenate([own, np.array(item.get('groups', []), np.float32).reshape(-1, 5)])
    canvas, placed, keep = letterbox(image, both[:, :4], size, rng)
    labels = both[keep, 4].astype(int)
    is_own = keep < len(own)
    return canvas, (placed[is_own], labels[is_own]), (placed[~is_own], labels[~is_own])


def evaluate(model, data, items, num_classes, size, device, batch=16):
    """在驗證集上算 mAP@0.5（每一類的 AP 平均，沒有標註的類別不算）。子類別的框算母類別，落在「一群東西」框裡的
    多餘偵測不算錯。回傳兩種分數：map50 照 Open Images 官方規則只評這張影像人工確認過的類別；
    map50_all 每張影像的每個類別都評（比較接近實際使用，沒畫到框的真實物體也會被當成猜錯）。"""
    import torch
    model.eval()
    scores = {}
    for mode in ('map50', 'map50_all'):
        scores[mode] = _evaluate_mode(model, data, items, num_classes, size, device, batch, mode == 'map50')
    model.train()
    return scores


def _evaluate_mode(model, data, items, num_classes, size, device, batch, only_checked):
    import torch
    detections = [[] for _ in range(num_classes)]
    truths = [dict() for _ in range(num_classes)]
    groups = [dict() for _ in range(num_classes)]
    with torch.no_grad():
        for start in range(0, len(items), batch):
            chunk = items[start:start + batch]
            canvases, gts = [], []
            for item in chunk:
                image = Image.open(os.path.join(data, 'images', f'{item["id"]}.jpg')).convert('RGB')
                canvas, own, crowd = place_boxes(image, item, size)
                canvases.append(np.asarray(canvas, np.float32) / 255)
                known = item.get('known')
                gts.append((own, crowd, set(known) if only_checked and known is not None else set(range(num_classes))))
            x = torch.from_numpy(np.stack(canvases)).permute(0, 3, 1, 2).to(device)
            heat_logits, reg = model(x)
            heat, reg = peaks(heat_logits).cpu().numpy(), reg.float().cpu().numpy()
            for j, ((boxes, labels), (crowd, crowd_labels), checked) in enumerate(gts):
                key = start + j
                for c in checked:
                    truths[c][key] = boxes[labels == c]
                    if np.any(crowd_labels == c):
                        groups[c][key] = crowd[crowd_labels == c]
                for c, s, *box in decode(heat[j], reg[j], top_k=100, threshold=0.01):
                    if c in checked:
                        detections[c].append((key, s, box))
    aps = [average_precision(detections[c], truths[c], groups=groups[c]) for c in range(num_classes)]
    valid = [a for a in aps if a is not None]
    return (float(np.mean(valid)) if valid else 0.0), aps


def plan_epochs(epochs, hours, minutes_per_epoch):
    """有時間上限（小時）時，照第一輪花的時間把總輪數縮到九成時間內跑得完，至少 1 輪；hours 為 0 表示不限。"""
    if not hours:
        return epochs
    return max(1, min(epochs, int(0.9 * hours * 60 / max(minutes_per_epoch, 1e-6))))


def train(args):
    import torch
    classes, items = load_items(args.data)
    rng = random.Random(args.seed)
    rng.shuffle(items)
    held = max(1, int(len(items) * args.val_fraction))
    val_items, train_items = items[:held], items[held:]
    if args.val_data:
        _, val_items = load_items(args.val_data)
    val_root = args.val_data or args.data
    device = 'cuda' if torch.cuda.is_available() else 'cpu'
    torch.manual_seed(args.seed)
    model = build_model(len(classes), args.width).to(device)
    dataset = make_dataset(args.data, train_items, len(classes), args.size, True, args.ignore_unchecked)
    loader = torch.utils.data.DataLoader(dataset,
                                         batch_size=args.batch, shuffle=True, num_workers=args.workers,
                                         drop_last=len(train_items) > args.batch, pin_memory=device == 'cuda',
                                         persistent_workers=args.workers > 0)
    steps = [args.epochs * len(loader)]  # 第一輪跑完後可能依時間上限縮短
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    warmup = min(500, steps[0] // 10)
    schedule = torch.optim.lr_scheduler.LambdaLR(optimizer, lambda s: min(1, (s + 1) / max(1, warmup)) * 0.5 * (1 + math.cos(math.pi * min(1, s / steps[0]))))
    scaler = torch.amp.GradScaler(enabled=device == 'cuda')
    os.makedirs(args.out, exist_ok=True)
    with open(os.path.join(args.out, 'config.json'), 'w', encoding='utf-8') as f:
        json.dump({'classes': classes, 'size': args.size, 'width': args.width, 'stride': STRIDE}, f, ensure_ascii=False)
    best, started, epochs, epoch = -1.0, time.time(), args.epochs, 0
    while epoch < epochs:
        epoch += 1
        total, count = 0.0, 0
        for x, heat, reg, mask, weight, _ in loader:
            x, heat, reg, mask, weight = (t.to(device, non_blocking=True) for t in (x, heat, reg, mask, weight))
            with torch.autocast(device, enabled=device == 'cuda'):
                heat_logits, reg_pred = model(x)
            heat_loss, reg_loss = losses(heat_logits, reg_pred, heat, reg, mask, weight)
            loss = heat_loss + reg_loss
            optimizer.zero_grad(set_to_none=True)
            scaler.scale(loss).backward()
            scaler.unscale_(optimizer)
            torch.nn.utils.clip_grad_norm_(model.parameters(), 10)
            scaler.step(optimizer)
            scaler.update()
            schedule.step()
            total, count = total + loss.item(), count + 1
        line = {'epoch': epoch, 'loss': round(total / max(count, 1), 4), 'minutes': round((time.time() - started) / 60, 1)}
        if epoch == 1 and args.hours:
            epochs = plan_epochs(args.epochs, args.hours, (time.time() - started) / 60)
            steps[0] = epochs * len(loader)
            line['planned_epochs'] = epochs
        if epoch % args.eval_every == 0 or epoch == epochs:
            for mode, (score, aps) in evaluate(model, val_root, val_items, len(classes), args.size, device).items():
                line[mode] = round(score, 4)
                line[mode.replace('map', 'ap')] = {classes[c]: (round(a, 3) if a is not None else None) for c, a in enumerate(aps)}
            if line['map50_all'] > best:  # 用比較嚴格、接近實際使用的分數挑最好的權重
                best = line['map50_all']
                torch.save(model.state_dict(), os.path.join(args.out, 'best.pt'))
        torch.save(model.state_dict(), os.path.join(args.out, 'last.pt'))
        print(json.dumps(line, ensure_ascii=False), flush=True)
        with open(os.path.join(args.out, 'metrics.jsonl'), 'a', encoding='utf-8') as f:
            f.write(json.dumps(line, ensure_ascii=False) + '\n')


def export(args):
    import torch
    with open(os.path.join(args.run, 'config.json'), encoding='utf-8') as f:
        config = json.load(f)
    model = build_model(len(config['classes']), config['width'])
    weights = os.path.join(args.run, 'best.pt' if os.path.exists(os.path.join(args.run, 'best.pt')) else 'last.pt')
    model.load_state_dict(torch.load(weights, map_location='cpu'))
    model.eval()

    class Exported(torch.nn.Module):
        def __init__(self):
            super().__init__()
            self.net = model

        def forward(self, x):
            heat_logits, reg = self.net(x)
            return peaks(heat_logits), reg

    size = config['size']
    path = os.path.join(args.run, 'model.onnx')
    torch.onnx.export(Exported(), torch.zeros(1, 3, size, size), path, input_names=['image'], output_names=['heat', 'reg'],
                      opset_version=17, dynamo=False)
    print(f'{path}：{os.path.getsize(path) / 1e6:.1f} MB，參數 {sum(p.numel() for p in model.parameters()) / 1e6:.2f} M')


def export_web(args):
    """
    匯出給網站用的模型資料夾（Transformers.js 本機模型的格式）：config.json 與 onnx/model.onnx。
    輸入 pixel_values（0～1 的 RGB，長寬可以是任意 32 的倍數），輸出 logits 與 pred_boxes，和 D-FINE 相同，
    網站沿用同一套解碼程式。model_type 寫 d_fine 只是讓 Transformers.js 用「物件偵測、輸出 logits 與 pred_boxes」
    的方式執行這個 ONNX 檔，模型本身是這裡從零訓練的。
    """
    import torch
    with open(os.path.join(args.run, 'config.json'), encoding='utf-8') as f:
        config = json.load(f)
    model = build_model(len(config['classes']), config['width'])
    model.load_state_dict(torch.load(os.path.join(args.run, 'best.pt'), map_location='cpu'))
    model.eval()

    class Web(torch.nn.Module):
        def __init__(self):
            super().__init__()
            self.net = model

        def forward(self, pixel_values):
            return web_outputs(*self.net(pixel_values))

    os.makedirs(os.path.join(args.out, 'onnx'), exist_ok=True)
    path = os.path.join(args.out, 'onnx', 'model.onnx')
    size = config['size']
    torch.onnx.export(Web(), torch.zeros(1, 3, size, size), path, input_names=['pixel_values'],
                      output_names=['logits', 'pred_boxes'], opset_version=17, dynamo=False,
                      dynamic_axes={'pixel_values': {2: 'height', 3: 'width'}, 'logits': {1: 'queries'},
                                    'pred_boxes': {1: 'queries'}})
    labels = {str(i): name for i, name in enumerate(config['classes'])}
    web_config = {'model_type': 'd_fine', 'architectures': ['DFineForObjectDetection'], 'num_labels': len(labels),
                  'id2label': labels, 'label2id': {name: int(i) for i, name in labels.items()},
                  'own_detector': {'trained_from_scratch': True, 'train_size': size, 'width': config['width'],
                                   'stride': STRIDE, 'data': 'Open Images V7'}}
    with open(os.path.join(args.out, 'config.json'), 'w', encoding='utf-8') as f:
        json.dump(web_config, f, ensure_ascii=False, indent=2)
    print(f'{path}：{os.path.getsize(path) / 1e6:.2f} MB')


def main(argv=None):
    parser = argparse.ArgumentParser(description='自己從零訓練的物件偵測模型')
    sub = parser.add_subparsers(dest='command', required=True)
    p = sub.add_parser('prepare')
    p.add_argument('--out', required=True)
    p.add_argument('--split', default='validation', choices=sorted(BOXES_URL))
    p.add_argument('--classes', nargs='+', required=True)
    p.add_argument('--max-images', type=int, default=1000)
    p.add_argument('--threads', type=int, default=32)
    p.add_argument('--seed', type=int, default=0)
    t = sub.add_parser('train')
    t.add_argument('--data', required=True)
    t.add_argument('--val-data', default='')
    t.add_argument('--out', required=True)
    t.add_argument('--size', type=int, default=384)
    t.add_argument('--width', type=float, default=1.0)
    t.add_argument('--epochs', type=int, default=30)
    t.add_argument('--batch', type=int, default=32)
    t.add_argument('--lr', type=float, default=2e-3)
    t.add_argument('--workers', type=int, default=2)
    t.add_argument('--val-fraction', type=float, default=0.1)
    t.add_argument('--eval-every', type=int, default=5)
    t.add_argument('--hours', type=float, default=0, help='訓練時間上限（小時），0 表示不限')
    t.add_argument('--ignore-unchecked', action='store_true', help='沒人確認過的類別猜錯不罰')
    t.add_argument('--seed', type=int, default=0)
    e = sub.add_parser('export')
    e.add_argument('--run', required=True)
    w = sub.add_parser('export-web', help='匯出給網站用的模型資料夾')
    w.add_argument('--run', required=True)
    w.add_argument('--out', required=True)
    args = parser.parse_args(argv)
    {'prepare': prepare, 'train': train, 'export': export, 'export-web': export_web}[args.command](args)


if __name__ == '__main__':
    main()
