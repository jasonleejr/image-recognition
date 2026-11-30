/**
 * 「模型與資料來源」區塊：把 catalog 的內容畫成表格。
 * 文件和程式用同一份資料，所以表格上的分數永遠和實際載入的模型一致。
 */
(function (root) {
  'use strict';

  const { catalog } = root.VisionCore;
  const { ui } = root.VisionApp;

  const TIER_TEXT = Object.freeze({
    best: '預設（最強）',
    light: '輕量',
    mobile: '手機、平板',
    alt: '替代（只認 80 類）',
    own: '自己從零訓練（30 類）',
  });

  function link(source) {
    return ui.el('a', { text: source.label, attrs: { href: source.url, target: '_blank', rel: 'noopener noreferrer' } });
  }

  function modelRow(m) {
    return ui.el('tr', { className: m.tier === 'best' ? 'is-best' : '' }, [
      ui.el('td', { text: catalog.findCapability(m.capability).title }),
      ui.el('td', {}, [ui.el('strong', { text: m.name }), ui.el('span', { className: 'cell-sub', text: m.variant })]),
      ui.el('td', { text: TIER_TEXT[m.tier] }),
      ui.el('td', { className: 'num', text: catalog.formatScore(m.score) }),
      ui.el('td', { text: m.score ? m.score.benchmark : '—' }),
      ui.el('td', { className: 'num', text: m.released }),
      ui.el('td', { text: m.license }),
      ui.el('td', {}, [ui.el('ul', { className: 'source-list' }, m.sources.map((s) => ui.el('li', {}, [link(s)])))]),
    ]);
  }

  function rejectedRow(r) {
    const cap = catalog.findCapability(r.capability);
    return ui.el('tr', {}, [
      ui.el('td', { text: cap ? cap.title : '全部' }),
      ui.el('td', {}, [link({ label: r.name, url: r.url })]),
      ui.el('td', { className: 'num', text: r.score }),
      ui.el('td', { text: r.reason }),
    ]);
  }

  function table(caption, headers, rows) {
    return ui.el('div', { className: 'table-wrap' }, [
      ui.el('table', { className: 'spec-table' }, [
        ui.el('caption', { text: caption }),
        ui.el('thead', {}, [ui.el('tr', {}, headers.map((h) => ui.el('th', { text: h, attrs: { scope: 'col' } })))]),
        ui.el('tbody', {}, rows),
      ]),
    ]);
  }

  function renderSourcesPanel(container) {
    container.replaceChildren(
      table('採用的模型', ['能力', '模型', '角色', '分數', '評測基準', '發表', '授權', '來源'], catalog.MODELS.map(modelRow)),
      table('評估後沒有採用', ['能力', '模型', '公開分數', '沒有採用的原因'], catalog.REJECTED.map(rejectedRow)),
      ui.el('h3', { text: '執行環境與資料集' }),
      ui.el('ul', { className: 'source-list inline' }, catalog.PLATFORM_SOURCES.map((s) => ui.el('li', {}, [link(s)]))),
    );
  }

  root.VisionApp = Object.assign({}, root.VisionApp, { renderSourcesPanel });
})(self);
