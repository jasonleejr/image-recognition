/**
 * 每個分頁上方的「模型」下拉選單與規格列，選項直接由 catalog 產生。
 * 規格列顯示：公開評測分數、下載量、授權——讓使用者在下載前就知道自己選的是什麼。
 */
(function (root) {
  'use strict';

  const { catalog } = root.VisionCore;
  const { ui } = root.VisionApp;

  const TIER_TEXT = Object.freeze({ best: '最強', light: '輕量' });

  /**
   * 開啟頁面時判斷一次：手機、平板或記憶體 4 GB 以下的裝置，每個分頁預設用輕量版（見 catalog.isConstrainedDevice）。
   * main.js 的下載確認框也用這個結果說明原因。
   */
  const deviceProfile = Object.freeze({
    constrained: catalog.isConstrainedDevice({
      uaMobile: navigator.userAgentData ? navigator.userAgentData.mobile : undefined,
      userAgent: navigator.userAgent,
      maxTouchPoints: navigator.maxTouchPoints,
      deviceMemory: navigator.deviceMemory,
    }),
  });

  /**
   * @param {string} capability
   * @param {{ select: HTMLSelectElement, spec: HTMLElement }} nodes
   * @param {(spec: object) => 'webgpu'|'wasm'} getDevice 每個模型各自的裝置（顯示卡不支援 shader-f16 時可能不同）
   */
  function createModelPicker(capability, nodes, getDevice) {
    const options = catalog.modelsFor(capability);
    let listener = () => {};

    nodes.select.replaceChildren(
      ...options.map((m) =>
        ui.el('option', { text: `${TIER_TEXT[m.tier]}｜${m.name}`, attrs: { value: m.key } }),
      ),
    );
    nodes.select.value = catalog.defaultModel(capability, { constrained: deviceProfile.constrained }).key;

    function current() {
      return catalog.findModel(nodes.select.value);
    }

    function renderSpec() {
      const m = current();
      const device = getDevice(m);
      const item = (key, text) => ui.el('span', { className: 'spec-item' }, [ui.el('span', { className: 'spec-key', text: key }), ui.el('span', { text })]);
      const measured = catalog.formatMeasured(m.measured);
      nodes.spec.replaceChildren(
        item('評測', `${m.score ? m.score.benchmark : '—'}　${catalog.formatScore(m.score)}`),
        ...(measured ? [item('實測', measured)] : []),
        item('下載', `${catalog.formatSize(catalog.downloadMB(m, device))}（${catalog.precisionText(m, device)}）`),
        item('授權', m.license),
      );
      nodes.spec.dataset.tier = m.tier;
    }

    nodes.select.addEventListener('change', () => {
      renderSpec();
      listener(current());
    });
    renderSpec();

    return Object.freeze({
      current,
      key: () => current().key,
      refresh: renderSpec,
      /** @param {(spec: object) => void} fn */
      onChange(fn) {
        listener = fn;
      },
      /** @param {string} key */
      set(key) {
        if (options.some((m) => m.key === key)) {
          nodes.select.value = key;
          renderSpec();
        }
      },
      /** @param {boolean} disabled @param {string} [reason] */
      setLocked(disabled, reason = '') {
        nodes.select.disabled = disabled;
        nodes.select.title = reason;
      },
    });
  }

  root.VisionApp = Object.assign({}, root.VisionApp, { createModelPicker, deviceProfile });
})(self);
