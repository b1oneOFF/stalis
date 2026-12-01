// OCR local (Tesseract) : rend le texte des pages scannées cherchable, sélectionnable et copiable.
import { createWorker, OEM } from 'tesseract.js';
import { icon } from './icons.js';
import { modal, closeModal, toast } from './ui.js';

const url = (p) => new URL(p, location.href).href;
const MAX_PIXELS = 14e6;

// pages qui n'ont (presque) pas de texte : probablement scannées
export async function pagesWithoutText(doc) {
  const out = [];
  for (const [i, p] of doc.pages.entries()) {
    if (doc.ocrItems.has(`${p.src}:${p.index}`)) continue;
    const items = await doc.textItems(p);
    const chars = items.reduce((n, it) => n + it.str.trim().length, 0);
    if (chars < 15) out.push(i);
  }
  return out;
}

export async function ocrDialog(app) {
  const tab = app.active;
  if (!tab) return;
  const doc = tab.doc;
  const empty = await pagesWithoutText(doc);
  const cur = tab.viewer.currentPage;
  const dlg = modal(`
    <h2>${icon('ocr', 20)} Reconnaître le texte (OCR)</h2>
    <div class="form">
      <p class="muted">Rend le texte des pages scannées cherchable, sélectionnable et copiable. Tout se fait sur ton PC.</p>
      <div class="frow"><span>Pages</span><div class="seg" data-g="pages">
        <button data-v="empty" class="${empty.length ? 'on' : ''}" ${empty.length ? '' : 'disabled'}>Sans texte (${empty.length})</button>
        <button data-v="cur" class="${empty.length ? '' : 'on'}">Page ${cur + 1}</button>
        <button data-v="all">Toutes (${doc.pages.length})</button></div></div>
      <div class="frow"><span>Langue</span><div class="seg" data-g="lang"><button data-v="fra+eng" class="on">Français + anglais</button><button data-v="fra">Français</button><button data-v="eng">Anglais</button></div></div>
      <div class="factions"><button class="btn ghost" data-close>Annuler</button><button class="btn" data-go>${icon('ocr', 16)} Lancer</button></div>
    </div>`);
  const opt = { pages: empty.length ? 'empty' : 'cur', lang: 'fra+eng' };
  dlg.addEventListener('click', (e) => {
    const b = e.target.closest('.seg button');
    if (b && !b.disabled) {
      opt[b.parentElement.dataset.g] = b.dataset.v;
      b.parentElement.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    }
    if (e.target.closest('[data-close]')) closeModal();
    if (e.target.closest('[data-go]')) {
      closeModal();
      const idx = opt.pages === 'empty' ? empty : opt.pages === 'cur' ? [cur] : [...doc.pages.keys()];
      runOcr(app, tab, idx, opt.lang.split('+'));
    }
  });
}

export async function runOcr(app, tab, indices, langs = ['fra', 'eng']) {
  const doc = tab.doc;
  const busyEl = document.querySelector('#busy');
  const label = busyEl.querySelector('span');
  busyEl.classList.add('show', 'cancellable');
  let cancelled = false;
  const stopBtn = document.createElement('button');
  stopBtn.className = 'link';
  stopBtn.textContent = 'Arrêter';
  stopBtn.onclick = () => { cancelled = true; label.textContent = 'Arrêt…'; };
  busyEl.appendChild(stopBtn);
  let k = 0, worker = null, words = 0;
  const show = (pct) => { label.textContent = `OCR · page ${k + 1} / ${indices.length}${pct != null ? ` · ${Math.round(pct * 100)} %` : ''}`; };
  try {
    show(null);
    worker = await createWorker(langs, OEM.LSTM_ONLY, {
      workerPath: url('./dist/ocr/worker.min.js'),
      corePath: url('./dist/ocr/core'),
      langPath: url('./dist/ocr/lang'),
      gzip: true,
      cacheMethod: 'none',
      workerBlobURL: false,
      logger: (m) => { if (m.status === 'recognizing text') show(m.progress); },
    });
    await worker.setParameters({ preserve_interword_spaces: '1' });
    for (; k < indices.length && !cancelled; k++) {
      show(0);
      const page = doc.pages[indices[k]];
      words += await ocrPage(doc, page, worker);
      tab.viewer.setTextSel(null);
    }
  } catch (e) {
    console.error(e);
    toast(`OCR impossible : ${e.message || e}`, { kind: 'error', ms: 6000 });
    return;
  } finally {
    await worker?.terminate();
    stopBtn.remove();
    busyEl.classList.remove('show', 'cancellable');
  }
  doc._sIndex = null;
  doc.touch();
  toast(`${cancelled ? 'OCR arrêté' : 'Texte reconnu'} : ${words} mots sur ${k} page${k > 1 ? 's' : ''}. Enregistre pour l’intégrer au PDF.`, { kind: 'ok', ms: 5000 });
}

async function ocrPage(doc, page, worker) {
  const src = doc.sources.get(page.src);
  const info = src.pageInfo[page.index];
  const rot0 = info.rotate; // repère d'origine de la page (indépendant des rotations faites dans Stalis)
  const pg = await doc.pdfPage(page);
  const base = pg.getViewport({ scale: 1, rotation: rot0 });
  const scale = Math.min(300 / 72, Math.sqrt(MAX_PIXELS / (base.width * base.height)));
  const vp = pg.getViewport({ scale, rotation: rot0 });
  const c = document.createElement('canvas');
  c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
  await pg.render({ canvasContext: c.getContext('2d', { alpha: false }), viewport: vp, background: '#ffffff' }).promise;
  const { data } = await worker.recognize(c, {}, { blocks: true, text: false });
  c.width = c.height = 0;
  const words = [];
  for (const b of data.blocks || []) for (const par of b.paragraphs || []) for (const line of par.lines || []) {
    const ws = (line.words || []).filter((w) => w.confidence > 35 && w.text.trim());
    ws.forEach((w, i) => {
      const { x0, y0, x1, y1 } = w.bbox;
      const last = i === ws.length - 1;
      words.push({ str: last ? w.text : `${w.text} `, x: x0 / scale, y: y0 / scale, w: (x1 - x0) / scale, h: (y1 - y0) / scale, eol: last });
    });
  }
  doc.ocrItems.set(`${page.src}:${page.index}`, { rotation: rot0, w: base.width, h: base.height, words });
  for (const p of doc.pages) if (p.src === page.src && p.index === page.index) doc.invalidateText(p);
  return words.length;
}
