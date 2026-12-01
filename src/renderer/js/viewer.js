// Visionneuse : caméra (zoom/pan), rendu des pages net à tous les zooms, couches d'annotations, entrées.
import { pdfjsLib } from './pdfio.js';
import { annotSvg, isHighlightLayer, bbox } from './annots.js';
import { TOOLS, annotAt } from './tools.js';
import { selRects, selText, isEmpty } from './textsel.js';

const GAP = 28;
const MIN_S = 0.08, MAX_S = 10;
const MAX_BASE_PIXELS = 10e6; // au-delà : tuile de détail sur la zone visible
const svgNS = 'http://www.w3.org/2000/svg';
const svgCache = new WeakMap();
const cachedSvg = (a) => { let s = svgCache.get(a); if (!s) { s = annotSvg(a); svgCache.set(a, s); } return s; };

export class Viewer {
  constructor(doc, host, app) {
    this.doc = doc;
    this.app = app;
    this.el = document.createElement('div');
    this.el.className = 'viewer';
    this.el.tabIndex = -1;
    this.stage = document.createElement('div');
    this.stage.className = 'stage';
    this.el.appendChild(this.stage);
    host.appendChild(this.el);
    this.s = 1; this.tx = 0; this.ty = 0;
    this.pvs = new Map();
    this.layoutInfo = { maxW: 1, totalH: 1 };
    this.selection = { pageId: null, ids: new Set() };
    this.editingId = null;
    this.pointers = new Map();
    this.gesture = null;
    this.toolCtx = null;
    this.lastPenTime = 0;
    this.spaceDown = false;
    this.currentPage = 0;
    this.searchHits = [];
    this.searchActive = -1;
    this.ro = new ResizeObserver(() => this.onResize());
    this.ro.observe(this.el);
    this.unsub = doc.on((kind) => {
      if (kind === 'pages') { this.textSel = null; this.layout(); }
      if (kind === 'change' || kind === 'pages') { this.renderAllAnnots(); this.renderSelection(); }
    });
    this.bindInput();
    this.layout();
    this.currentPage = 0;
    this.fitWidth(false);
  }
  destroy() {
    this.unsub();
    this.ro.disconnect();
    for (const pv of this.pvs.values()) pv.task?.cancel?.();
    this.el.remove();
  }
  get vw() { return this.el.clientWidth || 1; }
  get vh() { return this.el.clientHeight || 1; }
  page(pv) { return this.doc.pageById(pv.id); }

  // ---------- mise en page
  layout() {
    const seen = new Set();
    let y = 0, maxW = 0;
    for (const p of this.doc.pages) maxW = Math.max(maxW, p.w);
    this.doc.pages.forEach((p, i) => {
      seen.add(p.id);
      let pv = this.pvs.get(p.id);
      if (!pv) { pv = this.createPageView(p); this.pvs.set(p.id, pv); }
      if (pv.rotation !== p.rotation || pv.w !== p.w || pv.h !== p.h) this.resetPageView(pv, p);
      pv.index = i;
      pv.x = -p.w / 2; pv.y = y;
      Object.assign(pv.el.style, { left: `${pv.x}px`, top: `${pv.y}px` });
      if (pv.el.parentNode !== this.stage || this.stage.children[i] !== pv.el) this.stage.insertBefore(pv.el, this.stage.children[i] || null);
      y += p.h + GAP;
    });
    for (const [id, pv] of this.pvs) if (!seen.has(id)) { pv.task?.cancel?.(); pv.el.remove(); this.pvs.delete(id); }
    this.layoutInfo = { maxW, totalH: Math.max(1, y - GAP) };
    if (this.textSel && !this.doc.pageById(this.textSel.pageId)) this.textSel = null;
    this.applyCamera();
  }
  createPageView(p) {
    const el = document.createElement('div');
    el.className = 'page';
    el.dataset.id = p.id;
    el.innerHTML = `<canvas class="base"></canvas><canvas class="detail"></canvas>
      <svg class="hl" xmlns="${svgNS}"></svg><svg class="an" xmlns="${svgNS}"></svg>
      <div class="annotationLayer"></div><svg class="ov" xmlns="${svgNS}"></svg>`;
    const pv = {
      id: p.id, el,
      base: el.querySelector('canvas.base'), detail: el.querySelector('canvas.detail'),
      hl: el.querySelector('svg.hl'), an: el.querySelector('svg.an'), ov: el.querySelector('svg.ov'),
      forms: el.querySelector('.annotationLayer'),
      q: 0, detailKey: '', task: null, detailTask: null, lastAnnots: null, formsDone: false,
    };
    this.resetPageView(pv, p);
    return pv;
  }
  resetPageView(pv, p) {
    pv.rotation = p.rotation; pv.w = p.w; pv.h = p.h;
    pv.el.style.width = `${p.w}px`; pv.el.style.height = `${p.h}px`;
    for (const s of [pv.hl, pv.an, pv.ov]) s.setAttribute('viewBox', `0 0 ${p.w} ${p.h}`);
    pv.q = 0; pv.detailKey = ''; pv.lastAnnots = null;
    pv.task?.cancel?.(); pv.task = null;
    pv.detail.style.display = 'none';
    pv.forms.innerHTML = ''; pv.formsDone = false;
  }

  // ---------- caméra
  onResize() {
    if (!this._sized && this.vw > 10) { this._sized = true; this.currentPage = 0; this.fitWidth(false); return; }
    this.applyCamera();
  }
  clampCamera() {
    const { maxW, totalH } = this.layoutInfo;
    const s = this.s;
    const cw = maxW * s, chh = totalH * s;
    const vw = this.vw, vh = this.vh;
    const mx = 48;
    if (cw + mx * 2 <= vw) this.tx = vw / 2;
    else this.tx = Math.min(maxW / 2 * s + mx, Math.max(vw - maxW / 2 * s - mx, this.tx));
    const top = vh * 0.35, bottom = vh * 0.35;
    if (chh + 64 <= vh) this.ty = (vh - chh) / 2;
    else this.ty = Math.min(Math.max(top, 32), Math.max(vh - chh - Math.max(bottom, 32), this.ty));
  }
  applyCamera() {
    if (!this.el.clientWidth) return; // onglet caché : on garde les pages déjà rendues
    this.clampCamera();
    this.stage.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.s})`;
    this.el.style.setProperty('--s', this.s);
    this.updateVisible();
    this.renderSelection();
    this.app.onViewerCamera?.(this);
    clearTimeout(this._renderT);
    this._renderT = setTimeout(() => this.renderVisible(), this._gestureActive ? 220 : 90);
  }
  setZoom(s, cx = this.vw / 2, cy = this.vh / 2) {
    s = Math.min(MAX_S, Math.max(MIN_S, s));
    const wx = (cx - this.tx) / this.s, wy = (cy - this.ty) / this.s;
    this.s = s;
    this.tx = cx - wx * s; this.ty = cy - wy * s;
    this.applyCamera();
  }
  animateZoom(target, cx = this.vw / 2, cy = this.vh / 2) {
    cancelAnimationFrame(this._anim);
    const from = this.s, t0 = performance.now(), dur = 180;
    const step = (t) => {
      const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      this.setZoom(from * Math.pow(target / from, e), cx, cy);
      if (k < 1) this._anim = requestAnimationFrame(step);
    };
    this._anim = requestAnimationFrame(step);
  }
  zoomBy(f) { this.animateZoom(this.s * f); }
  fitWidth(anim = true) {
    const pIdx = this.currentPage;
    const target = Math.min(1.6, Math.max(MIN_S, (this.vw - 120) / this.layoutInfo.maxW));
    if (!anim) { this.s = target; this.ty = 0; this.scrollToPage(pIdx, false); this.currentPage = pIdx; this.app.onPageChange?.(this); return; }
    this.animateZoom(target);
  }
  fitPage() {
    const p = this.doc.pages[this.currentPage];
    if (!p) return;
    this.s = Math.min((this.vw - 80) / p.w, (this.vh - 60) / p.h);
    this.scrollToPage(this.currentPage, false);
  }
  scrollToPage(i, smooth = true) {
    const p = this.doc.pages[i];
    if (!p) return;
    const pv = this.pvs.get(p.id);
    const targetTy = 112 - pv.y * this.s;
    if (!smooth) { this.ty = targetTy; this.applyCamera(); return; }
    this.panTo(this.tx, targetTy);
  }
  panTo(tx, ty) {
    cancelAnimationFrame(this._anim);
    const fx = this.tx, fy = this.ty, t0 = performance.now(), dur = 260;
    const step = (t) => {
      const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      this.tx = fx + (tx - fx) * e; this.ty = fy + (ty - fy) * e;
      this.applyCamera();
      if (k < 1) this._anim = requestAnimationFrame(step);
    };
    this._anim = requestAnimationFrame(step);
  }
  revealRect(pageId, r, zoomIn = false) {
    const pv = this.pvs.get(pageId);
    if (!pv) return;
    if (zoomIn && this.s < 1) this.s = 1.2;
    const cx = (pv.x + r.x + r.w / 2) * this.s, cy = (pv.y + r.y + r.h / 2) * this.s;
    this.panTo(this.vw / 2 - cx, this.vh / 2 - cy);
  }
  screenToWorld(cx, cy) {
    const b = this.el.getBoundingClientRect();
    return [(cx - b.left - this.tx) / this.s, (cy - b.top - this.ty) / this.s];
  }
  // page sous un point écran (avec tolérance si strict = false)
  hitPage(clientX, clientY, strict = true) {
    const [wx, wy] = this.screenToWorld(clientX, clientY);
    let best = null, bestD = Infinity;
    for (const p of this.doc.pages) {
      const pv = this.pvs.get(p.id);
      const x = wx - pv.x, y = wy - pv.y;
      if (x >= 0 && y >= 0 && x <= p.w && y <= p.h) return { pv, page: p, x, y };
      const d = Math.max(0, -y, y - p.h);
      if (d < bestD) { bestD = d; best = { pv, page: p, x, y }; }
    }
    return strict ? null : best;
  }
  local(pv, clientX, clientY) {
    const [wx, wy] = this.screenToWorld(clientX, clientY);
    return [wx - pv.x, wy - pv.y];
  }

  // ---------- rendu PDF
  visibleRange(margin = 0.6) {
    const top = (-this.ty - this.vh * margin) / this.s, bot = (this.vh * (1 + margin) - this.ty) / this.s;
    return [top, bot];
  }
  updateVisible() {
    const [top, bot] = this.visibleRange(0);
    const mid = (this.vh / 2 - this.ty) / this.s;
    let cur = 0;
    for (const p of this.doc.pages) {
      const pv = this.pvs.get(p.id);
      if (!pv) continue;
      const vis = pv.y + p.h >= top && pv.y <= bot;
      pv.el.classList.toggle('offscreen', !vis && (pv.y + p.h < top - this.vh * 3 / this.s || pv.y > bot + this.vh * 3 / this.s));
      if (pv.y <= mid) cur = pv.index;
    }
    if (cur !== this.currentPage) { this.currentPage = cur; this.app.onPageChange?.(this); }
  }
  renderVisible() {
    const [top, bot] = this.visibleRange(0.8);
    const far = 4 * this.vh / this.s;
    for (const p of this.doc.pages) {
      const pv = this.pvs.get(p.id);
      const vis = pv.y + p.h >= top && pv.y <= bot;
      if (vis) {
        this.renderBase(pv, p);
        this.renderDetail(pv, p);
        this.renderAnnots(pv, p);
        this.renderForms(pv, p);
        this.doc.textItemsSync(p); // prépare la sélection de texte
      } else if (pv.y + p.h < top - far || pv.y > bot + far) {
        if (pv.q) { pv.task?.cancel?.(); pv.base.width = pv.base.height = 0; pv.q = 0; }
        pv.detail.style.display = 'none'; pv.detailKey = '';
      }
    }
  }
  async renderBase(pv, p) {
    const dpr = window.devicePixelRatio || 1;
    const cap = Math.sqrt(MAX_BASE_PIXELS / (p.w * p.h));
    const q = Math.min(cap, Math.max(0.5, this.s * dpr));
    if (pv.q && Math.abs(pv.q - q) / q < 0.12) return;
    if (pv.rendering && Math.abs(pv.rendering - q) / q < 0.12) return;
    pv.task?.cancel?.();
    pv.rendering = q;
    try {
      const pg = await this.doc.pdfPage(p);
      const vp = pg.getViewport({ scale: q, rotation: p.rotation });
      const c = document.createElement('canvas');
      c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
      const task = pg.render({ canvasContext: c.getContext('2d', { alpha: false }), viewport: vp, annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS, background: '#ffffff' });
      pv.task = task;
      await task.promise;
      if (pv.rendering !== q) return;
      const ctx = pv.base.getContext('2d');
      pv.base.width = c.width; pv.base.height = c.height;
      ctx.drawImage(c, 0, 0);
      pv.q = q;
      this.app.onPageRendered?.(this, pv, p);
    } catch (e) {
      if (!(e instanceof pdfjsLib.RenderingCancelledException) && e?.name !== 'RenderingCancelledException') console.warn(e);
    } finally {
      if (pv.rendering === q) pv.rendering = 0;
    }
  }
  async renderDetail(pv, p) {
    const dpr = window.devicePixelRatio || 1;
    const want = this.s * dpr;
    const cap = Math.sqrt(MAX_BASE_PIXELS / (p.w * p.h));
    if (want <= cap * 1.1) { pv.detail.style.display = 'none'; pv.detailKey = ''; return; }
    // zone visible de la page (coords page)
    const x0 = Math.max(0, -this.tx / this.s - pv.x), y0 = Math.max(0, -this.ty / this.s - pv.y);
    const x1 = Math.min(p.w, (this.vw - this.tx) / this.s - pv.x), y1 = Math.min(p.h, (this.vh - this.ty) / this.s - pv.y);
    if (x1 <= x0 || y1 <= y0) { pv.detail.style.display = 'none'; return; }
    const key = `${want.toFixed(3)}|${x0.toFixed(1)}|${y0.toFixed(1)}|${x1.toFixed(1)}|${y1.toFixed(1)}`;
    if (pv.detailKey === key) return;
    pv.detailKey = key;
    pv.detailTask?.cancel?.();
    try {
      const pg = await this.doc.pdfPage(p);
      const vp = pg.getViewport({ scale: want, rotation: p.rotation });
      const c = document.createElement('canvas');
      c.width = Math.ceil((x1 - x0) * want); c.height = Math.ceil((y1 - y0) * want);
      const task = pg.render({ canvasContext: c.getContext('2d', { alpha: false }), viewport: vp, transform: [1, 0, 0, 1, -x0 * want, -y0 * want], annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS, background: '#ffffff' });
      pv.detailTask = task;
      await task.promise;
      if (pv.detailKey !== key) return;
      pv.detail.width = c.width; pv.detail.height = c.height;
      pv.detail.getContext('2d').drawImage(c, 0, 0);
      Object.assign(pv.detail.style, { display: 'block', left: `${x0}px`, top: `${y0}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` });
    } catch (e) {
      if (e?.name !== 'RenderingCancelledException') console.warn(e);
    }
  }
  async renderForms(pv, p) {
    if (pv.formsDone) return;
    pv.formsDone = true;
    try {
      const pg = await this.doc.pdfPage(p);
      const annotations = await pg.getAnnotations({ intent: 'display' });
      const useful = annotations.filter((a) => a.annotationType === pdfjsLib.AnnotationType.WIDGET || a.annotationType === pdfjsLib.AnnotationType.LINK);
      if (!useful.length) return;
      const vp = pg.getViewport({ scale: 1, rotation: p.rotation }).clone({ dontFlip: true });
      const src = this.doc.sources.get(p.src);
      const app = this.app;
      const viewer = this;
      const linkService = {
        externalLinkTarget: 2, externalLinkRel: 'noopener noreferrer nofollow', isInPresentationMode: false,
        addLinkAttributes(link, url) { link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; },
        getDestinationHash: () => '#', getAnchorUrl: () => '#',
        async goToDestination(dest) {
          try {
            const explicit = typeof dest === 'string' ? await src.pdfjs.getDestination(dest) : dest;
            const ref = explicit?.[0];
            const idx = typeof ref === 'number' ? ref : await src.pdfjs.getPageIndex(ref);
            const target = viewer.doc.pages.findIndex((x) => x.src === p.src && x.index === idx);
            if (target >= 0) viewer.scrollToPage(target);
          } catch { /* lien interne invalide */ }
        },
        executeNamedAction() {}, executeSetOCGState() {}, getAttachmentContent: async () => null,
        eventBus: null,
      };
      const layer = new pdfjsLib.AnnotationLayer({ div: pv.forms, page: pg, viewport: vp, linkService, annotationStorage: src.pdfjs.annotationStorage, accessibilityManager: null, annotationCanvasMap: null });
      await layer.render({ annotations: useful, renderForms: true, enableScripting: false, hasJSActions: false, fieldObjects: null, imageResourcesPath: '' });
      pv.forms.addEventListener('input', () => { if (!src.formsDirty) { src.formsDirty = true; } app.onFormEdited?.(viewer); });
      pv.forms.addEventListener('change', () => app.onFormEdited?.(viewer));
    } catch (e) { console.warn('formulaires', e); }
  }

  // ---------- annotations
  renderAllAnnots() {
    const [top, bot] = this.visibleRange(2);
    for (const p of this.doc.pages) {
      const pv = this.pvs.get(p.id);
      if (pv && pv.y + p.h >= top && pv.y <= bot) this.renderAnnots(pv, p);
      else if (pv) pv.lastAnnots = null;
    }
  }
  renderAnnots(pv, p = this.page(pv), force = false) {
    if (!force && pv.lastAnnots === p.annots && pv.lastEditing === this.editingId) return;
    pv.lastAnnots = p.annots; pv.lastEditing = this.editingId;
    let hl = '', an = '';
    for (const a of p.annots) {
      const s = a.id === this.editingId ? annotSvg(a, { hideText: true }) : cachedSvg(a);
      if (isHighlightLayer(a)) hl += s; else an += s;
    }
    pv.hl.innerHTML = hl;
    pv.an.innerHTML = an;
  }

  // ---------- sélection de texte du PDF
  setTextSel(sel) {
    this.textSel = sel;
    for (const pv of this.pvs.values()) pv.ov.querySelector('.textsel')?.remove();
    if (sel) {
      const page = this.doc.pageById(sel.pageId);
      const pv = this.pvs.get(sel.pageId);
      const items = page && this.doc.textItemsSync(page);
      if (pv && items) {
        const g = document.createElementNS(svgNS, 'g');
        g.setAttribute('class', 'textsel');
        g.innerHTML = selRects(items, sel).map(([x, y, w, h]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="1"/>`).join('');
        pv.ov.insertBefore(g, pv.ov.firstChild);
      }
    }
    clearTimeout(this._tsT);
    this._tsT = setTimeout(() => this.app.onSelection?.(this), 30);
  }
  textSelInfo() {
    const sel = this.textSel;
    if (!sel || isEmpty(sel)) return null;
    const page = this.doc.pageById(sel.pageId);
    const items = page && this.doc.textItemsSync(page);
    if (!items) return null;
    return { page, rects: selRects(items, sel), text: selText(items, sel) };
  }

  // ---------- sélection
  select(pageId, ids, add = false) {
    if (ids.length && this.textSel) this.setTextSel(null);
    if (!add || this.selection.pageId !== pageId) this.selection = { pageId, ids: new Set() };
    ids.forEach((id) => this.selection.ids.add(id));
    if (!this.selection.ids.size) this.selection.pageId = null;
    this.renderSelection();
    this.app.onSelection?.(this);
  }
  clearSelection() {
    if (!this.selection.ids.size) return;
    this.selection = { pageId: null, ids: new Set() };
    this.renderSelection();
    this.app.onSelection?.(this);
  }
  selectedAnnots() {
    const p = this.selection.pageId && this.doc.pageById(this.selection.pageId);
    if (!p) return [];
    return p.annots.filter((a) => this.selection.ids.has(a.id));
  }
  selectionBox() {
    const list = this.selectedAnnots();
    if (!list.length) return null;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const a of list) { const b = bbox(a); x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h); }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  renderSelection() {
    for (const pv of this.pvs.values()) { const g = pv.ov.querySelector('.sel'); if (g) g.remove(); }
    const pageId = this.selection.pageId;
    if (!pageId) return;
    const pv = this.pvs.get(pageId);
    const list = this.selectedAnnots();
    if (!pv || !list.length) { if (pv) this.selection = { pageId: null, ids: new Set() }; return; }
    const k = 1 / this.s;
    const g = document.createElementNS(svgNS, 'g');
    g.setAttribute('class', 'sel');
    let html = '';
    if (list.length > 1) for (const a of list) { const b = bbox(a); html += `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" class="sel-item" stroke-width="${k}"/>`; }
    const single = list.length === 1 ? list[0] : null;
    if (single && (single.type === 'line' || single.type === 'arrow')) {
      for (const [x, y, h] of [[single.x1, single.y1, 'p1'], [single.x2, single.y2, 'p2']]) html += `<circle cx="${x}" cy="${y}" r="${6 * k}" class="handle" data-h="${h}" stroke-width="${1.5 * k}"/>`;
    } else {
      const b = this.selectionBox();
      const pad = 3 * k;
      const x = b.x - pad, y = b.y - pad, w = b.w + pad * 2, h = b.h + pad * 2;
      html += `<rect x="${x}" y="${y}" width="${w}" height="${h}" class="sel-box" stroke-width="${1.5 * k}"/>`;
      const fixed = single && single.type === 'note';
      if (!fixed) {
        const hs = 9 * k;
        const H = { nw: [x, y], n: [x + w / 2, y], ne: [x + w, y], e: [x + w, y + h / 2], se: [x + w, y + h], s: [x + w / 2, y + h], sw: [x, y + h], w: [x, y + h / 2] };
        for (const [name, [hx, hy]] of Object.entries(H)) {
          if ((name === 'n' || name === 's') && w < 40 * k) continue;
          if ((name === 'e' || name === 'w') && h < 40 * k) continue;
          html += `<rect x="${hx - hs / 2}" y="${hy - hs / 2}" width="${hs}" height="${hs}" rx="${2 * k}" class="handle" data-h="${name}" stroke-width="${1.5 * k}"/>`;
        }
      }
    }
    g.innerHTML = html;
    pv.ov.appendChild(g);
  }
  overlay(pv) {
    let g = pv.ov.querySelector('.live');
    if (!g) { g = document.createElementNS(svgNS, 'g'); g.setAttribute('class', 'live'); pv.ov.appendChild(g); }
    return g;
  }
  clearOverlays() { for (const pv of this.pvs.values()) pv.ov.querySelector('.live')?.remove(); }

  // ---------- recherche
  setSearchHits(hits, active) {
    this.searchHits = hits; this.searchActive = active;
    for (const pv of this.pvs.values()) pv.ov.querySelector('.search')?.remove();
    const byPage = new Map();
    hits.forEach((h, i) => { if (!byPage.has(h.pageId)) byPage.set(h.pageId, []); byPage.get(h.pageId).push([h, i]); });
    for (const [pid, list] of byPage) {
      const pv = this.pvs.get(pid);
      if (!pv) continue;
      const g = document.createElementNS(svgNS, 'g');
      g.setAttribute('class', 'search');
      g.innerHTML = list.map(([h, i]) => h.rects.map(([x, y, w, hh]) => `<rect x="${x - 1}" y="${y - 1}" width="${w + 2}" height="${hh + 2}" rx="2" class="${i === active ? 'hit active' : 'hit'}"/>`).join('')).join('');
      pv.ov.insertBefore(g, pv.ov.firstChild);
    }
    const h = hits[active];
    if (h) {
      const r = h.rects[0];
      this.revealRect(h.pageId, { x: r[0], y: r[1], w: r[2], h: r[3] });
    }
  }

  // ---------- entrées
  bindInput() {
    const el = this.el;
    el.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    el.addEventListener('pointerdown', (e) => this.onDown(e));
    el.addEventListener('pointermove', (e) => this.onMove(e));
    el.addEventListener('pointerup', (e) => this.onUp(e));
    el.addEventListener('pointercancel', (e) => this.onUp(e, true));
    el.addEventListener('lostpointercapture', (e) => { if (this.pointers.has(e.pointerId)) this.onUp(e, true); });
    el.addEventListener('dblclick', (e) => this.tool()?.dblclick?.(this, this.makeCtx(e)));
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); this.app.onContextMenu?.(this, e, this.makeCtx(e)); });
    el.addEventListener('pointerleave', () => this.tool()?.leave?.(this));
    // gestes natifs Safari/Chromium (pas de « gesturestart » sous Windows, mais on bloque le zoom de page)
    el.addEventListener('gesturestart', (e) => e.preventDefault());
  }
  tool() { return TOOLS[this.app.state.tool]; }
  onWheel(e) {
    e.preventDefault();
    if (this.app.closeTransient) this.app.closeTransient();
    const b = this.el.getBoundingClientRect();
    const cx = e.clientX - b.left, cy = e.clientY - b.top;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.vh : 1;
    cancelAnimationFrame(this._anim);
    this._gestureActive = true;
    clearTimeout(this._gestT);
    this._gestT = setTimeout(() => { this._gestureActive = false; this.renderVisible(); }, 160);
    if (e.ctrlKey || e.metaKey) {
      // pincement du trackpad (Chromium l'envoie en wheel + ctrlKey) ou Ctrl + molette
      const dy = e.deltaY * unit;
      const isMouseWheel = Math.abs(dy) >= 50 && Number.isInteger(dy);
      const f = isMouseWheel ? (dy > 0 ? 1 / 1.18 : 1.18) : Math.exp(-dy * 0.0105);
      this.setZoom(this.s * Math.min(1.35, Math.max(0.74, f)), cx, cy);
      return;
    }
    let dx = e.deltaX * unit, dy = e.deltaY * unit;
    if (e.shiftKey && !dx) { dx = dy; dy = 0; }
    this.tx -= dx; this.ty -= dy;
    this.applyCamera();
    // garde le tracé en cours sous le curseur
    if (this.toolCtx) this.onMove(e, true);
  }
  makeCtx(e) {
    const hit = this.hitPage(e.clientX, e.clientY, false);
    return hit ? { ...hit, e, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey, pressure: e.pointerType === 'pen' ? e.pressure : 0.5, pointerType: e.pointerType } : null;
  }
  onDown(e) {
    if (e.target.closest('.annotationLayer') && this.app.state.tool === 'select' && e.target.closest('input,textarea,select,button,a,.buttonWidgetAnnotation,.linkAnnotation')) return;
    if (e.target.closest('.text-editor, .note-pop')) return;
    this.el.focus({ preventScroll: true });
    this.app.closeTransient?.();
    const type = e.pointerType;
    if (type === 'pen') this.lastPenTime = performance.now();
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type });

    if (type === 'touch') {
      const touches = [...this.pointers.entries()].filter(([, p]) => p.type === 'touch');
      if (touches.length >= 2) {
        // deuxième doigt : on annule le trait éventuel et on passe en pincement
        if (this.toolCtx) { this.tool()?.cancel?.(this, this.toolCtx); this.toolCtx = null; }
        this.startPinch();
        try { this.el.setPointerCapture(e.pointerId); } catch { /* déjà capturé */ }
        return;
      }
      const penRecently = performance.now() - this.lastPenTime < 4000;
      // au doigt, en mode sélection : on attrape l'objet touché, sinon on fait défiler
      let onObject = false;
      if (this.app.state.tool === 'select') {
        const c = this.makeCtx(e);
        onObject = !!(c && (e.target.dataset?.h || annotAt(this, this.doc.pageById(c.pv.id), c.x, c.y)));
      }
      if (!onObject && (!this.app.settings.fingerDraw || penRecently || this.app.state.tool === 'hand')) { this.startPan(e); return; }
    }
    if (type === 'mouse' && (e.button === 1 || (e.button === 0 && (this.spaceDown || this.app.state.tool === 'hand')))) { this.startPan(e); return; }
    if (e.button !== 0 && !(type === 'pen' && e.button === 5)) return;
    if (this.gesture) return;
    try { this.el.setPointerCapture(e.pointerId); } catch { /* pointeur synthétique */ }
    const eraserBtn = type === 'pen' && (e.buttons & 32 || e.button === 5);
    const toolName = eraserBtn ? 'eraser' : this.app.state.tool;
    const tool = TOOLS[toolName];
    const ctx = this.makeCtx(e);
    if (!tool || !ctx) return;
    ctx.toolName = toolName;
    ctx.pointerId = e.pointerId;
    this.toolCtx = ctx;
    tool.down?.(this, ctx);
  }
  onMove(e, fromWheel = false) {
    const p = this.pointers.get(e.pointerId);
    if (p) { p.x = e.clientX; p.y = e.clientY; }
    if (this.gesture) { this.updateGesture(e); return; }
    const ctx = this.toolCtx;
    if (ctx && (fromWheel || ctx.pointerId === e.pointerId)) {
      const tool = TOOLS[ctx.toolName];
      const evs = !fromWheel && e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      for (const ev of evs.length ? evs : [e]) {
        const [x, y] = this.local(ctx.pv, ev.clientX, ev.clientY);
        tool.move?.(this, ctx, { x, y, pressure: ev.pointerType === 'pen' ? ev.pressure : 0.5, shift: ev.shiftKey, alt: ev.altKey, e: ev });
      }
      return;
    }
    if (!fromWheel && e.pointerType !== 'touch') this.tool()?.hover?.(this, this.makeCtx(e));
  }
  onUp(e, cancelled = false) {
    this.pointers.delete(e.pointerId);
    if (this.gesture) {
      const touches = [...this.pointers.values()].filter((p) => p.type === 'touch');
      if (this.gesture.kind === 'pinch' && touches.length === 1) { this.startPinch(); return; }
      if (this.gesture.pointerId === e.pointerId || !this.pointers.size) this.endGesture();
      return;
    }
    const ctx = this.toolCtx;
    if (ctx && ctx.pointerId === e.pointerId) {
      this.toolCtx = null;
      const tool = TOOLS[ctx.toolName];
      if (cancelled) tool.cancel?.(this, ctx); else tool.up?.(this, ctx, e);
    }
  }
  startPan(e) {
    try { this.el.setPointerCapture(e.pointerId); } catch { /* pointeur synthétique */ }
    this.gesture = { kind: 'pan', pointerId: e.pointerId, x: e.clientX, y: e.clientY, tx: this.tx, ty: this.ty, vx: 0, vy: 0, t: performance.now() };
    this.el.classList.add('panning');
    this._gestureActive = true;
  }
  startPinch() {
    const t = [...this.pointers.values()].filter((p) => p.type === 'touch').slice(0, 2);
    if (t.length < 2) { this.endGesture(); return; }
    const b = this.el.getBoundingClientRect();
    const cx = (t[0].x + t[1].x) / 2 - b.left, cy = (t[0].y + t[1].y) / 2 - b.top;
    this.gesture = { kind: 'pinch', d: Math.hypot(t[0].x - t[1].x, t[0].y - t[1].y), cx, cy, s: this.s, wx: (cx - this.tx) / this.s, wy: (cy - this.ty) / this.s };
    this._gestureActive = true;
  }
  updateGesture(e) {
    const g = this.gesture;
    if (g.kind === 'pan') {
      if (e.pointerId !== g.pointerId) return;
      const now = performance.now(), dt = Math.max(1, now - g.t);
      const nx = g.tx + (e.clientX - g.x), ny = g.ty + (e.clientY - g.y);
      g.vx = (nx - this.tx) / dt; g.vy = (ny - this.ty) / dt; g.t = now;
      this.tx = nx; this.ty = ny;
      this.applyCamera();
    } else {
      const t = [...this.pointers.values()].filter((p) => p.type === 'touch').slice(0, 2);
      if (t.length < 2) return;
      const b = this.el.getBoundingClientRect();
      const d = Math.hypot(t[0].x - t[1].x, t[0].y - t[1].y);
      const cx = (t[0].x + t[1].x) / 2 - b.left, cy = (t[0].y + t[1].y) / 2 - b.top;
      this.s = Math.min(MAX_S, Math.max(MIN_S, g.s * (d / g.d)));
      this.tx = cx - g.wx * this.s; this.ty = cy - g.wy * this.s;
      this.applyCamera();
    }
  }
  endGesture() {
    const g = this.gesture;
    this.gesture = null;
    this.el.classList.remove('panning');
    this._gestureActive = false;
    // inertie après un glissé tactile
    if (g && g.kind === 'pan' && performance.now() - g.t < 60 && Math.hypot(g.vx, g.vy) > 0.4) {
      let vx = g.vx * 16, vy = g.vy * 16;
      const step = () => {
        vx *= 0.93; vy *= 0.93;
        this.tx += vx; this.ty += vy;
        this.applyCamera();
        if (Math.hypot(vx, vy) > 0.4 && !this.gesture) this._anim = requestAnimationFrame(step);
      };
      this._anim = requestAnimationFrame(step);
    } else this.renderVisible();
  }
}
