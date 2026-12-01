// Impression : les pages sont rendues en images (avec ou sans annotations) puis envoyées à la boîte d'impression Windows.
import { exportDocument, openPdfjs, pdfjsLib } from './pdfio.js';
import { icon } from './icons.js';
import { modal, closeModal, toast } from './ui.js';

// « 1-3, 5, 8- » -> indices (base 0)
export function parseRange(str, count) {
  const out = new Set();
  for (const part of String(str).split(/[,;]+/)) {
    const m = part.trim().match(/^(\d*)\s*(?:[-–à]\s*(\d*))?$/);
    if (!m || (!m[1] && !m[2])) { if (part.trim()) return null; continue; }
    const a = m[1] ? +m[1] : 1;
    const b = part.includes('-') || part.includes('–') || part.includes('à') ? (m[2] ? +m[2] : count) : a;
    if (a < 1 || b > count || a > b) return null;
    for (let i = a; i <= b; i++) out.add(i - 1);
  }
  return [...out].sort((x, y) => x - y);
}

export function printDialog(app) {
  const tab = app.active;
  if (!tab) return;
  const n = tab.doc.pages.length;
  const cur = tab.viewer.currentPage + 1;
  const dlg = modal(`
    <h2>${icon('printer', 20)} Imprimer</h2>
    <div class="form">
      <div class="frow"><span>Pages</span><div class="seg" data-g="pages">
        <button data-v="all" class="on">Toutes (${n})</button><button data-v="cur">Page ${cur}</button><button data-v="range">Choisir</button></div></div>
      <div class="frow range-row" hidden><span></span><input class="inp" placeholder="ex. 1-3, 5" data-range></div>
      <div class="frow"><span>Annotations</span><div class="seg" data-g="annots"><button data-v="1" class="on">Avec</button><button data-v="0">Sans</button></div></div>
      <div class="frow"><span>Qualité</span><div class="seg" data-g="dpi"><button data-v="150" class="on">Standard</button><button data-v="300">Haute</button></div></div>
      <p class="err" hidden></p>
      <div class="factions"><button class="btn ghost" data-close>Annuler</button><button class="btn" data-go>${icon('printer', 16)} Imprimer</button></div>
    </div>`, 'print-modal');
  const opt = { pages: 'all', annots: '1', dpi: '150' };
  dlg.addEventListener('click', async (e) => {
    const b = e.target.closest('.seg button');
    if (b) {
      const g = b.parentElement.dataset.g;
      opt[g] = b.dataset.v;
      b.parentElement.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
      dlg.querySelector('.range-row').hidden = opt.pages !== 'range';
      if (opt.pages === 'range') dlg.querySelector('[data-range]').focus();
    }
    if (e.target.closest('[data-close]')) closeModal();
    if (e.target.closest('[data-go]')) {
      let idx = opt.pages === 'all' ? [...Array(n).keys()] : opt.pages === 'cur' ? [cur - 1] : parseRange(dlg.querySelector('[data-range]').value, n);
      if (!idx || !idx.length) { const er = dlg.querySelector('.err'); er.hidden = false; er.textContent = `Pages invalides : écris par exemple 1-3, 5 (entre 1 et ${n}).`; return; }
      closeModal();
      await printPages(app, idx, { annots: opt.annots === '1', dpi: +opt.dpi });
    }
  });
  dlg.querySelector('[data-range]').addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') dlg.querySelector('[data-go]').click(); });
}

// rend les pages choisies en JPEG
export async function renderForPrint(doc, indices, { annots = true, dpi = 150, onProgress } = {}) {
  const scale = dpi / 72;
  let getPage;
  if (annots) {
    const flat = await exportDocument(doc, { flatten: true });
    const pdf = await openPdfjs(flat);
    getPage = (i) => pdf.getPage(i + 1);
  } else {
    getPage = (i) => doc.pdfPage(doc.pages[i]);
  }
  const out = [];
  for (const [k, i] of indices.entries()) {
    const p = doc.pages[i];
    const pg = await getPage(i);
    // l'export aplati applique déjà la rotation de la page
    const vp = pg.getViewport({ scale, rotation: annots ? pg.rotate : p.rotation });
    const c = document.createElement('canvas');
    c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
    await pg.render({ canvasContext: c.getContext('2d', { alpha: false }), viewport: vp, background: '#ffffff', annotationMode: annots ? pdfjsLib.AnnotationMode.ENABLE : pdfjsLib.AnnotationMode.ENABLE_STORAGE }).promise;
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
    out.push({ blob, w: vp.width / scale, h: vp.height / scale });
    c.width = c.height = 0;
    onProgress?.(k + 1, indices.length);
  }
  return out;
}

export async function printPages(app, indices, opts) {
  const done = app.busy('Préparation de l’impression…');
  let frame, urls = [];
  try {
    const imgs = await renderForPrint(app.active.doc, indices, { ...opts, onProgress: (k, t) => { document.querySelector('#busy span').textContent = `Préparation… ${k} / ${t}`; } });
    urls = imgs.map((i) => URL.createObjectURL(i.blob));
    frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:800px;height:600px;border:0';
    document.body.appendChild(frame);
    const d = frame.contentDocument;
    d.open();
    d.write(`<!doctype html><html><head><title>${app.active.doc.name.replace(/[<>&]/g, '')}</title><style>
      @page { margin: 0; }
      html, body { margin: 0; padding: 0; background: #fff; }
      .pg { width: 100vw; height: 100vh; display: flex; align-items: center; justify-content: center; break-after: page; overflow: hidden; }
      .pg:last-child { break-after: auto; }
      img { max-width: 100%; max-height: 100%; display: block; }
    </style></head><body>${urls.map((u) => `<div class="pg"><img src="${u}"></div>`).join('')}</body></html>`);
    d.close();
    await Promise.all([...d.images].map((im) => (im.complete ? 0 : new Promise((r) => { im.onload = im.onerror = r; }))));
    done();
    frame.contentWindow.focus();
    if (window.__stalisPrintHook) { window.__stalisPrintHook(frame); return; } // tests
    frame.contentWindow.print();
  } catch (e) {
    console.error(e);
    toast(`Impression impossible : ${e.message || e}`, { kind: 'error', ms: 5000 });
  } finally {
    done();
    setTimeout(() => { frame?.remove(); urls.forEach((u) => URL.revokeObjectURL(u)); }, 1000);
  }
}
