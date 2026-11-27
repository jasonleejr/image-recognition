/**
 * 類別名稱翻譯：COCO 的 80 個英文類別 → 繁體中文。
 * 同時支援瀏覽器（掛在 window.VisionCore.labels）與 Node.js（module.exports）。
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.VisionCore = Object.assign({}, root.VisionCore, { labels: api });
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const COCO_LABELS_ZH = Object.freeze({
    person: '人',
    bicycle: '腳踏車',
    car: '汽車',
    motorcycle: '機車',
    airplane: '飛機',
    bus: '公車',
    train: '火車',
    truck: '卡車',
    boat: '船',
    'traffic light': '紅綠燈',
    'fire hydrant': '消防栓',
    'stop sign': '停車標誌',
    'parking meter': '停車收費器',
    bench: '長椅',
    bird: '鳥',
    cat: '貓',
    dog: '狗',
    horse: '馬',
    sheep: '羊',
    cow: '牛',
    elephant: '大象',
    bear: '熊',
    zebra: '斑馬',
    giraffe: '長頸鹿',
    backpack: '背包',
    umbrella: '雨傘',
    handbag: '手提包',
    tie: '領帶',
    suitcase: '行李箱',
    frisbee: '飛盤',
    skis: '滑雪板',
    snowboard: '滑雪單板',
    'sports ball': '球',
    kite: '風箏',
    'baseball bat': '球棒',
    'baseball glove': '棒球手套',
    skateboard: '滑板',
    surfboard: '衝浪板',
    'tennis racket': '網球拍',
    bottle: '瓶子',
    'wine glass': '酒杯',
    cup: '杯子',
    fork: '叉子',
    knife: '刀子',
    spoon: '湯匙',
    bowl: '碗',
    banana: '香蕉',
    apple: '蘋果',
    sandwich: '三明治',
    orange: '柳橙',
    broccoli: '花椰菜',
    carrot: '紅蘿蔔',
    'hot dog': '熱狗',
    pizza: '披薩',
    donut: '甜甜圈',
    cake: '蛋糕',
    chair: '椅子',
    couch: '沙發',
    'potted plant': '盆栽',
    bed: '床',
    'dining table': '餐桌',
    toilet: '馬桶',
    tv: '電視',
    laptop: '筆記型電腦',
    mouse: '滑鼠',
    remote: '遙控器',
    keyboard: '鍵盤',
    'cell phone': '手機',
    microwave: '微波爐',
    oven: '烤箱',
    toaster: '烤麵包機',
    sink: '水槽',
    refrigerator: '冰箱',
    book: '書',
    clock: '時鐘',
    vase: '花瓶',
    scissors: '剪刀',
    'teddy bear': '泰迪熊',
    'hair drier': '吹風機',
    toothbrush: '牙刷',
  });

  /**
   * D-FINE / RT-DETR 在 Hugging Face 上的設定檔沿用 PASCAL VOC 的寫法（例如 sofa、tvmonitor），
   * 與 COCO 官方名稱不同；先換成 COCO 名稱再查中文。
   */
  const LABEL_ALIASES = Object.freeze({
    motorbike: 'motorcycle',
    aeroplane: 'airplane',
    sofa: 'couch',
    pottedplant: 'potted plant',
    diningtable: 'dining table',
    tvmonitor: 'tv',
  });

  /**
   * @param {unknown} label
   * @returns {string} COCO 官方英文名稱；非字串回傳空字串
   */
  function canonicalLabel(label) {
    if (typeof label !== 'string') {
      return '';
    }
    return Object.prototype.hasOwnProperty.call(LABEL_ALIASES, label) ? LABEL_ALIASES[label] : label;
  }

  /**
   * @param {unknown} label COCO 英文類別
   * @returns {string} 中文名稱；查不到時回傳原字串，非字串回傳空字串
   */
  function toChinese(label) {
    const name = canonicalLabel(label);
    if (!name) {
      return '';
    }
    return Object.prototype.hasOwnProperty.call(COCO_LABELS_ZH, name) ? COCO_LABELS_ZH[name] : name;
  }

  /**
   * ImageNet 類別常是「tabby, tabby cat」這種多名稱格式，只取第一個。
   * @param {unknown} className
   * @returns {string}
   */
  function primaryImageNetName(className) {
    if (typeof className !== 'string') {
      return '';
    }
    return className.split(',')[0].trim();
  }

  return Object.freeze({ COCO_LABELS_ZH, LABEL_ALIASES, canonicalLabel, toChinese, primaryImageNetName });
});
