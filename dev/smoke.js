// Auto-test exécuté dans la vraie fenêtre Electron (STALIS_SMOKE=dev/smoke.js electron . fichier.pdf)
(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 50 && !(window.__stalis && window.__stalis.active); i++) await wait(200);
  const app = window.__stalis;
  const out = { opened: !!app?.active };
  if (!app?.active) return out;
  const doc = app.active.doc, v = app.active.viewer;
  await wait(1500);
  out.pages = doc.pages.length;
  out.canvasRendered = [...v.pvs.values()].filter((p) => p.q > 0).length;
  out.formsLayer = v.el.querySelectorAll('.annotationLayer input').length;
  out.thumbs = document.querySelectorAll('.thumb img').length;
  const page = doc.pages[0];
  doc.change('smoke', () => doc.annotsOf(page).push(
    { id: 'sm1', type: 'ink', points: [[100, 100, 0.5], [200, 130, 0.6], [300, 110, 0.5]], color: '#2563eb', width: 3, opacity: 1, pressure: true },
    { id: 'sm2', type: 'text', x: 100, y: 200, w: 200, h: 0, text: 'Électron OK', size: 14, color: '#111318', font: 'sans', align: 'left' },
  ));
  // enregistrement réel sur disque puis relecture
  const target = doc.path.replace(/\.pdf$/i, '-stalis-test.pdf');
  doc.path = target;
  out.saved = await app.save(app.active);
  const f = await window.stalis.readFile(target);
  out.savedBytes = f.data.length;
  const tab2 = await app.openBytes(new Uint8Array(f.data), 'relu.pdf');
  out.reloadedAnnots = tab2.doc.pages[0].annots.map((a) => a.type);
  out.title = document.title;
  return out;
})();
