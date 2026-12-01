// Auto-test OCR dans Electron (STALIS_SMOKE=dev/smoke-ocr.js electron . scan.pdf)
(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 50 && !(window.__stalis && window.__stalis.active); i++) await wait(200);
  const app = window.__stalis;
  const tab = app.active;
  const t0 = performance.now();
  const { runOcr } = window.__stalisLib;
  await runOcr(app, tab, [0], ['fra', 'eng']);
  const items = await tab.doc.textItems(tab.doc.pages[0]);
  return {
    secs: Math.round((performance.now() - t0) / 1000),
    words: items.length,
    text: items.map((i) => i.str).join('').slice(0, 120),
    errors: [...document.querySelectorAll('.toast.error')].map((t) => t.textContent),
  };
})();
