// Met en scène une page annotée pour la capture du README (STALIS_SMOKE=dev/shot.js STALIS_SHOT=docs/apercu.png)
(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 50 && !(window.__stalis && window.__stalis.active); i++) await wait(200);
  const app = window.__stalis;
  app.settings.sidebarOpen = true;
  document.body.classList.add('sidebar-open');
  const doc = app.active.doc, v = app.active.viewer, page = doc.pages[0];
  const items = await doc.textItems(page);
  const find = (s) => items.find((t) => t.str.includes(s));
  // rectangle d'un mot dans une ligne (largeurs mesurées comme l'app)
  const c = document.createElement('canvas').getContext('2d');
  c.font = '100px Arial';
  const word = (it, w) => {
    const i = it.str.indexOf(w), full = c.measureText(it.str).width;
    const x0 = it.x + (c.measureText(it.str.slice(0, i)).width / full) * it.w;
    const x1 = it.x + (c.measureText(it.str.slice(0, i + w.length)).width / full) * it.w;
    return { x: x0, y: it.y, w: x1 - x0, h: it.h };
  };
  const l1 = find('Lyre'), l4 = find('Dans environ'), l5 = find('Son disque'), box = find('Encadré');
  const lyre = word(l1, 'Lyre');
  const hl = word(l4, 'Dans environ douze mille ans');
  const wave = [];
  for (let i = 0; i <= 50; i++) { const x = l5.x + (i / 50) * l5.w * 0.72; wave.push([x, l5.y + l5.h + 3 + Math.sin(i / 2.2) * 1.6, 0.45 + 0.25 * Math.sin(i / 7)]); }
  doc.change('demo', () => doc.annotsOf(page).push(
    { id: 'h1', type: 'highlight', color: '#ffe14d', opacity: 0.5, rects: [[hl.x, hl.y, hl.w, hl.h]] },
    { id: 'e1', type: 'ellipse', x: lyre.x - 7, y: lyre.y - 5, w: lyre.w + 14, h: lyre.h + 10, color: '#e5484d', width: 1.8, fill: null, opacity: 1 },
    { id: 'a1', type: 'arrow', x1: lyre.x + 70, y1: l5.y + 48, x2: lyre.x + lyre.w / 2 + 6, y2: lyre.y + lyre.h + 8, color: '#e5484d', width: 1.8, opacity: 1 },
    { id: 't1', type: 'text', x: lyre.x + 40, y: l5.y + 52, w: 170, h: 0, text: 'Constellation à retenir !', size: 12, color: '#e5484d', font: 'sans', bold: true, align: 'left' },
    { id: 'w1', type: 'ink', points: wave, color: '#2563eb', width: 1.8, opacity: 1, pressure: true, sim: false },
    { id: 'm1', type: 'mark', kind: 'check', x: box.x - 24, y: box.y - 2, w: 15, h: 15, color: '#16a34a', width: 2.4 },
    { id: 's1', type: 'text', text: 'APPROUVÉ', size: 14, bold: true, color: '#16a34a', font: 'sans', align: 'center', border: true, bg: null, x: box.x + box.w - 100, y: box.y + 34, w: 104, h: 0 },
    { id: 'n1', type: 'note', x: find('Soleil').x + find('Soleil').w + 6, y: find('Soleil').y - 6, text: 'Vérifier la distance', color: '#ffd54a' },
  ));
  app.setTool('pen', { presetId: app.settings.presets[1].id });
  await wait(300);
  v.s = Math.min(1.45, (v.vw - 160) / page.w);
  v.ty = 128 - (l1.y - 70) * v.s;
  v.applyCamera();
  await wait(1800);
  return { ok: true };
})();
