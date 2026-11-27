/**
 * 辨識紀錄面板：顯示表格、匯出 CSV、清除紀錄。
 */
(function (root) {
  'use strict';

  const { history } = root.VisionCore;
  const { ui } = root.VisionApp;

  const UTF8_BOM = '﻿';

  function createHistoryPanel() {
    const body = ui.$('#history-body');
    const emptyNote = ui.$('#history-empty');
    const exportButton = ui.$('#btn-export-history');
    const clearButton = ui.$('#btn-clear-history');
    let entries = [];

    function render() {
      const rows = entries.map((entry) =>
        ui.el('tr', {}, [
          ui.el('td', { className: 'nowrap', text: history.formatTimestamp(entry.time) }),
          ui.el('td', { className: 'nowrap', text: entry.mode }),
          ui.el('td', { text: entry.source }),
          ui.el('td', { text: entry.result }),
        ]),
      );
      body.replaceChildren(...rows);
      emptyNote.hidden = entries.length > 0;
      exportButton.disabled = entries.length === 0;
      clearButton.disabled = entries.length === 0;
    }

    /** @param {{ time: number, mode: string, source: string, result: string }} entry */
    function add(entry) {
      entries = history.addEntry(entries, entry);
      render();
    }

    exportButton.addEventListener('click', () => {
      // 加上 BOM，Excel 開啟時中文才不會變成亂碼
      const blob = new Blob([UTF8_BOM + history.toCsv(entries)], { type: 'text/csv;charset=utf-8' });
      ui.downloadBlob(blob, `辨識紀錄-${history.fileStamp(Date.now())}.csv`);
    });

    clearButton.addEventListener('click', () => {
      if (window.confirm(`確定要清除全部 ${entries.length} 筆辨識紀錄嗎？`)) {
        entries = [];
        render();
      }
    });

    render();
    return Object.freeze({ add, count: () => entries.length });
  }

  root.VisionApp = Object.assign({}, root.VisionApp, { createHistoryPanel });
})(self);
