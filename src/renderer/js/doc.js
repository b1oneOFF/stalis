// Document ouvert dans un onglet : sources PDF, liste de pages, annotations, historique.
import { loadSource, makeBlankPage, pageTextItems } from './pdfio.js';
import { uid } from './annots.js';

const MAX_HISTORY = 400;

export class Doc {
  constructor() {
    this.id = uid('d');
    this.name = 'Sans titre.pdf';
    this.path = null;
    this.sources = new Map();
    this.primarySrc = null;
    this.pages = [];
    this.undoStack = [];
    this.redoStack = [];
    this.dirty = false;
    this.version = 0; // incrémenté à chaque changement
    this.savedVersion = 0;
    this.recoveryVersion = 0;
    this.listeners = new Set();
    this.textCache = new Map();
    this.textResolved = new Map();
    this.ocrItems = new Map(); // `${src}:${index}` -> mots OCR en coordonnées page non pivotée
    this._mut = null;
  }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(kind, info) { this.listeners.forEach((fn) => fn(kind, info)); }

  // ---------- sources
  async addSource(bytes, { kind = 'file', blobName = null } = {}) {
    const s = await loadSource(bytes);
    const id = uid('s');
    const src = { id, kind, bytes: s.bytes, pdfjs: s.pdfjs, encrypted: s.encrypted, blobName: blobName || `${id}.pdf`, pageInfo: [] };
    for (let i = 0; i < s.pdfjs.numPages; i++) {
      const pg = await s.pdfjs.getPage(i + 1);
      src.pageInfo.push({ rotate: pg.rotate, w: pg.view[2] - pg.view[0], h: pg.view[3] - pg.view[1] });
    }
    this.sources.set(id, src);
    if (!this.primarySrc) this.primarySrc = id;
    return { src, annots: s.annots };
  }
  makePage(srcId, index, rotation, annots = []) {
    const info = this.sources.get(srcId).pageInfo[index];
    const rot = ((rotation ?? info.rotate) % 360 + 360) % 360;
    const swap = rot % 180 !== 0;
    // l'échelle de la page est retrouvée dans ses mesures enregistrées
    const m = annots.find((a) => a.type === 'measure' && a.scale);
    return { id: uid('p'), src: srcId, index, rotation: rot, w: swap ? info.h : info.w, h: swap ? info.w : info.h, annots, scale: m ? m.scale : null };
  }
  // change l'échelle de pages et met à jour leurs mesures
  setScale(pageIds, scale) {
    this.change('Échelle', () => {
      this.pages = this.pages.map((p) => {
        if (!pageIds.includes(p.id)) return p;
        return { ...p, scale, annots: p.annots.map((a) => (a.type === 'measure' ? { ...a, scale } : a)) };
      });
    });
    this.emit('change');
  }
  static async open(bytes, name, path) {
    const d = new Doc();
    d.name = name; d.path = path;
    const { src, annots } = await d.addSource(bytes);
    for (let i = 0; i < src.pageInfo.length; i++) d.pages.push(d.makePage(src.id, i, undefined, annots.get(i) || []));
    return d;
  }
  async pdfPage(page) {
    return this.sources.get(page.src).pdfjs.getPage(page.index + 1);
  }
  textKey(page) { return `${page.src}:${page.index}:${page.rotation}`; }
  async textItems(page) {
    const key = this.textKey(page);
    if (!this.textCache.has(key)) {
      const p = (async () => {
        const items = await pageTextItems(await this.pdfPage(page), page.rotation);
        // texte reconnu par OCR (pages scannées) : ajouté après le texte natif
        const ocr = this.ocrItems?.get(`${page.src}:${page.index}`);
        if (ocr) items.push(...ocrToView(ocr, page));
        this.textResolved.set(key, items);
        return items;
      })();
      this.textCache.set(key, p);
    }
    return this.textCache.get(key);
  }
  // version synchrone (null tant que le texte n'est pas encore extrait)
  textItemsSync(page) {
    const key = this.textKey(page);
    if (!this.textResolved.has(key)) { this.textItems(page); return null; }
    return this.textResolved.get(key);
  }
  invalidateText(page) {
    for (const k of [...this.textCache.keys()]) if (k.startsWith(`${page.src}:${page.index}:`)) { this.textCache.delete(k); this.textResolved.delete(k); }
    this._sIndex = null;
  }

  // ---------- historique (annotations immuables, pages copiées superficiellement)
  snapshot() { return this.pages.map((p) => ({ ...p })); }
  begin(label = '') {
    if (this._mut) return;
    this._mut = { label, before: this.snapshot(), touched: new Set() };
  }
  // copie l'array d'annotations d'une page avant modification
  annotsOf(page) {
    if (!this._mut) throw new Error('begin() manquant');
    if (!this._mut.touched.has(page.id)) { page.annots = page.annots.slice(); this._mut.touched.add(page.id); }
    return page.annots;
  }
  end() {
    if (!this._mut) return;
    const m = this._mut;
    this._mut = null;
    this.undoStack.push({ label: m.label, pages: m.before });
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    this.redoStack = [];
    this.touch();
  }
  cancel() {
    if (!this._mut) return;
    this.pages = this._mut.before;
    this._mut = null;
    this.emit('pages');
  }
  // modifie l'état courant sans créer d'étape d'historique (fusion avec la précédente)
  amend(fn) {
    this.begin('');
    try { fn(); } finally { this._mut = null; }
    this.touch();
  }
  // abandonne un begin() sans rien avoir modifié
  discard() { this._mut = null; }
  change(label, fn) { this.begin(label); try { fn(); } finally { this.end(); } }
  touch() { this.version++; this.dirty = this.version !== this.savedVersion; this.emit('change'); }
  undo() {
    if (this._mut || !this.undoStack.length) return false;
    const s = this.undoStack.pop();
    this.redoStack.push({ label: s.label, pages: this.snapshot() });
    this.pages = s.pages.map((p) => ({ ...p }));
    this.touch(); this.emit('pages');
    return s.label;
  }
  redo() {
    if (this._mut || !this.redoStack.length) return false;
    const s = this.redoStack.pop();
    this.undoStack.push({ label: s.label, pages: this.snapshot() });
    this.pages = s.pages.map((p) => ({ ...p }));
    this.touch(); this.emit('pages');
    return s.label;
  }
  markSaved() { this.savedVersion = this.version; this.dirty = false; this.emit('saved'); }

  // ---------- annotations
  pageById(id) { return this.pages.find((p) => p.id === id); }
  addAnnot(page, a, label = 'Ajout') {
    this.change(label, () => this.annotsOf(page).push(a));
  }
  replaceAnnot(page, a) {
    const arr = this.annotsOf(page);
    const i = arr.findIndex((x) => x.id === a.id);
    if (i >= 0) arr[i] = a;
  }
  removeAnnots(page, ids) {
    const arr = this.annotsOf(page);
    page.annots = arr.filter((x) => !ids.includes(x.id));
  }

  // ---------- pages
  async insertBlank(at, style = 'blank', ref = null) {
    const r = ref || this.pages[Math.max(0, at - 1)] || { w: 595.28, h: 841.89 };
    const bytes = await makeBlankPage(r.w, r.h, style);
    const { src } = await this.addSource(bytes, { kind: 'blank' });
    this.change('Page ajoutée', () => {
      this.pages = this.pages.slice();
      this.pages.splice(at, 0, this.makePage(src.id, 0, 0));
    });
    this.emit('pages');
  }
  async appendPdf(bytes, at = this.pages.length) {
    const { src, annots } = await this.addSource(bytes);
    this.change('PDF fusionné', () => {
      this.pages = this.pages.slice();
      const add = src.pageInfo.map((_, i) => this.makePage(src.id, i, undefined, annots.get(i) || []));
      this.pages.splice(at, 0, ...add);
    });
    this.emit('pages');
    return src.pageInfo.length;
  }
  movePage(from, to) {
    if (from === to) return;
    this.change('Page déplacée', () => {
      this.pages = this.pages.slice();
      const [p] = this.pages.splice(from, 1);
      this.pages.splice(to, 0, p);
    });
    this.emit('pages');
  }
  deletePages(indices) {
    if (indices.length >= this.pages.length) return false;
    this.change('Page supprimée', () => { this.pages = this.pages.filter((_, i) => !indices.includes(i)); });
    this.emit('pages');
    return true;
  }
  duplicatePage(i) {
    this.change('Page dupliquée', () => {
      this.pages = this.pages.slice();
      const p = this.pages[i];
      this.pages.splice(i + 1, 0, { ...p, id: uid('p'), annots: p.annots.map((a) => ({ ...a, id: uid() })) });
    });
    this.emit('pages');
  }
  rotatePage(i, delta) {
    this.change('Rotation', () => {
      this.pages = this.pages.slice();
      const p = { ...this.pages[i] };
      const W = p.w, H = p.h;
      p.rotation = (((p.rotation + delta) % 360) + 360) % 360;
      p.w = H; p.h = W;
      p.annots = p.annots.map((a) => rotateAnnot(a, delta, W, H));
      this.pages[i] = p;
    });
    this.emit('pages');
  }

  // ---------- récupération après plantage
  recoveryState() {
    return JSON.stringify({
      v: 1, name: this.name, path: this.path, primarySrc: this.primarySrc, dirty: this.dirty,
      sources: [...this.sources.values()].map((s) => ({ id: s.id, kind: s.kind, blobName: s.blobName })),
      pages: this.pages,
    });
  }
  static async restore(json, getBlob) {
    const st = JSON.parse(json);
    const d = new Doc();
    d.name = st.name; d.path = st.path;
    const map = new Map();
    for (const s of st.sources) {
      const bytes = await getBlob(s.blobName);
      const { src } = await d.addSource(new Uint8Array(bytes), { kind: s.kind, blobName: s.blobName });
      map.set(s.id, src.id);
    }
    d.primarySrc = map.get(st.primarySrc) || d.primarySrc;
    d.pages = st.pages.map((p) => ({ ...p, src: map.get(p.src) }));
    d.version = 1; d.savedVersion = 0; d.dirty = true;
    return d;
  }
}

// mots OCR (stockés dans le repère de la page à sa rotation d'origine) -> éléments de texte en coordonnées vue
function ocrToView(ocr, page) {
  const delta = (((page.rotation - ocr.rotation) % 360) + 360) % 360;
  return ocr.words.map((w) => {
    const p1 = rotPt(w.x, w.y, delta, ocr.w, ocr.h), p2 = rotPt(w.x + w.w, w.y + w.h, delta, ocr.w, ocr.h);
    const x = Math.min(p1[0], p2[0]), y = Math.min(p1[1], p2[1]);
    const horiz = delta % 180 === 0;
    return { str: w.str, x, y, w: Math.abs(p2[0] - p1[0]), h: Math.abs(p2[1] - p1[1]), horiz, dir: delta === 180 || delta === 270 ? -1 : 1, size: w.h * 0.85, eol: w.eol, ocr: true };
  });
}

// rotation des annotations avec la page (coordonnées vue)
function rotPt(x, y, delta, W, H) {
  const d = ((delta % 360) + 360) % 360;
  if (d === 90) return [H - y, x];
  if (d === 180) return [W - x, H - y];
  if (d === 270) return [y, W - x];
  return [x, y];
}
function rotateAnnot(a, delta, W, H) {
  const b = { ...a };
  const box = (x, y, w, h) => {
    const p1 = rotPt(x, y, delta, W, H), p2 = rotPt(x + w, y + h, delta, W, H);
    return { x: Math.min(p1[0], p2[0]), y: Math.min(p1[1], p2[1]), w: Math.abs(p2[0] - p1[0]), h: Math.abs(p2[1] - p1[1]) };
  };
  switch (a.type) {
    case 'ink': b.points = a.points.map((p) => [...rotPt(p[0], p[1], delta, W, H), p[2]]); break;
    case 'polygon': case 'measure': b.points = a.points.map((p) => rotPt(p[0], p[1], delta, W, H)); break;
    case 'highlight': b.rects = a.rects.map(([x, y, w, h]) => { const r = box(x, y, w, h); return [r.x, r.y, r.w, r.h]; }); break;
    case 'line': case 'arrow': [b.x1, b.y1] = rotPt(a.x1, a.y1, delta, W, H); [b.x2, b.y2] = rotPt(a.x2, a.y2, delta, W, H); break;
    case 'note': { const [x, y] = rotPt(a.x + 11, a.y + 11, delta, W, H); b.x = x - 11; b.y = y - 11; break; }
    case 'text': case 'image': case 'sign': case 'mark': {
      // on garde l'objet droit : on déplace seulement son centre
      const [cx, cy] = rotPt(a.x + a.w / 2, a.y + (a.h || 0) / 2, delta, W, H);
      b.x = cx - a.w / 2; b.y = cy - (a.h || 0) / 2; break;
    }
    default: Object.assign(b, box(a.x, a.y, a.w, a.h));
  }
  return b;
}
