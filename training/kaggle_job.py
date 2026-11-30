"""
產生在 Kaggle 免費 GPU 上執行的訓練工作（kernel 資料夾）：python training/kaggle_job.py --user 你的帳號 --out training/work/kaggle-job
之後用 Kaggle 官方的指令送出：kaggle kernels push -p training/work/kaggle-job

Kaggle 的 script kernel 只能有一個程式檔，所以把 detector.py 原樣複製進去，最後換成這次要跑的步驟：
下載 Open Images 的訓練與驗證資料 → 從零訓練 → 匯出 ONNX。結果（權重、分數紀錄、model.onnx）存在 /kaggle/working，
可以用 kaggle kernels output 取回；影像暫存在 /tmp，不會佔用輸出空間。
"""
import argparse
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
ENTRY = "if __name__ == '__main__':\n    main()\n"

# 第一輪（可行性測試）：常見的室內外物品 30 類
CLASSES = ['Person', 'Car', 'Bicycle', 'Motorcycle', 'Bus', 'Dog', 'Cat', 'Bird', 'Chair', 'Table', 'Couch', 'Bed',
           'Bottle', 'Mug', 'Bowl', 'Mobile phone', 'Laptop', 'Computer keyboard', 'Computer mouse', 'Television',
           'Book', 'Clock', 'Backpack', 'Handbag', 'Footwear', 'Glasses', 'Houseplant', 'Umbrella', 'Knife', 'Spoon']


def job_entry(plan):
    steps = [
        ['prepare', '--out', '/tmp/train-data', '--split', 'train', '--classes', *plan['classes'],
         '--max-images', str(plan['train_images']), '--threads', '64'],
        ['prepare', '--out', '/tmp/val-data', '--split', 'validation', '--classes', *plan['classes'],
         '--max-images', str(plan['val_images']), '--threads', '64'],
        ['train', '--data', '/tmp/train-data', '--val-data', '/tmp/val-data', '--out', '/kaggle/working/run',
         '--size', str(plan['size']), '--width', str(plan['width']), '--epochs', str(plan['epochs']),
         '--batch', str(plan['batch']), '--workers', '4', '--eval-every', str(plan['eval_every']),
         '--hours', str(plan['hours'])],
        ['export', '--run', '/kaggle/working/run'],
    ]
    lines = [
        "if __name__ == '__main__':",
        '    import torch',
        '    if not torch.cuda.is_available():',
        "        raise SystemExit('沒有拿到 GPU（帳號要先完成手機驗證），停止以免在 CPU 上空跑')",
        "    print('GPU:', torch.cuda.get_device_name(0), 'torch', torch.__version__, flush=True)",
        f'    for step in {json.dumps(steps, ensure_ascii=False)}:',
        "        print('==> 步驟', step[0], flush=True)",
        '        try:',
        '            main(step)',
        '        except Exception as error:',
        "            if step[0] != 'export':",
        '                raise',
        "            print('匯出 ONNX 失敗（權重 best.pt 已存好，可以在本機匯出）：', repr(error), flush=True)",
        '',
    ]
    return '\n'.join(lines)


def build(args):
    with open(os.path.join(HERE, 'detector.py'), encoding='utf-8') as f:
        source = f.read()
    if ENTRY not in source:
        raise SystemExit('detector.py 的結尾改過了，找不到要替換的進入點')
    plan = {'classes': CLASSES, 'train_images': args.train_images, 'val_images': args.val_images, 'size': args.size,
            'width': args.width, 'epochs': args.epochs, 'batch': args.batch, 'eval_every': args.eval_every,
            'hours': args.hours}
    os.makedirs(args.out, exist_ok=True)
    with open(os.path.join(args.out, 'run.py'), 'w', encoding='utf-8', newline='\n') as f:
        f.write(source.replace(ENTRY, job_entry(plan)))
    metadata = {
        'id': f'{args.user}/{args.slug}', 'title': args.slug, 'code_file': 'run.py', 'language': 'python',
        'kernel_type': 'script', 'is_private': True, 'enable_gpu': True, 'enable_internet': True,
        'dataset_sources': [], 'competition_sources': [], 'kernel_sources': [],
    }
    with open(os.path.join(args.out, 'kernel-metadata.json'), 'w', encoding='utf-8') as f:
        json.dump(metadata, f, indent=2)
    print(json.dumps({'kernel': metadata['id'], **{k: v for k, v in plan.items() if k != 'classes'}, 'classes': len(CLASSES)}, ensure_ascii=False))


def main():
    parser = argparse.ArgumentParser(description='產生 Kaggle 上的訓練工作')
    parser.add_argument('--user', required=True, help='Kaggle 帳號名稱')
    # 第二輪（2026-11-30）：第一輪 30 輪跑 28 分鐘、分數在最後幾輪停住，所以模型加寬、照片加大加多、訓練加長
    parser.add_argument('--slug', default='own-detector-v2')
    parser.add_argument('--out', default=os.path.join(HERE, 'work', 'kaggle-job'))
    parser.add_argument('--train-images', type=int, default=60000)
    parser.add_argument('--val-images', type=int, default=3000)
    parser.add_argument('--size', type=int, default=416)
    parser.add_argument('--width', type=float, default=1.5)
    parser.add_argument('--epochs', type=int, default=80)
    parser.add_argument('--batch', type=int, default=64)
    parser.add_argument('--eval-every', type=int, default=5)
    parser.add_argument('--hours', type=float, default=7, help='訓練時間上限；Kaggle 一次最多 12 小時')
    build(parser.parse_args())


if __name__ == '__main__':
    main()
