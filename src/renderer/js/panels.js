// Panneau latéral (miniatures + liste des annotations) et recherche.
import { icon } from './icons.js';
import { annotSvg, describe, isHighlightLayer } from './annots.js';
import { subRect } from './pdfio.js';
import { $, esc, tip, menu } from './ui.js';

const THUMB_W = 132;

export class Sidebar {
  constructor(app) {
    this.app = app;
    this.el = $('#sidebar');
    this.tab = 'pages';
    this.el.innerHTML = `
      <div class="sb-tabs">
        <button data-sb="pages" class="on">${icon('pages', 16)} Pages</button>
        <button data-sb="annots">${icon('list', 16)} Annotations <span class="count"></span></button>
      </div>
      <div class="sb-body"><div class="thumbs"></div><div class="annots-list" hidden></div></div>
      <div class="sb-foot">
        <button class="btn ghost small" data-act="add-page">${icon('pageAdd', 15)} Page</button>
        <button class="btn ghost small" data-act="merge">${icon('merge', 15)} Ajouter un PDF</button>
      </div>`;
    this.thumbs = this.el.querySelector('.thumbs');
    this.list = this.el.querySelector('.annots-list');
    this.io = new IntersectionObserver((ents) => ents.forEach((en) => { if (en.isIntersecting) this.renderThumb(en.target); }), { root: this.el.querySelector('.sb-body'), rootMargin: '300px' });
    this.el.addEventListener('click', (e) => this.onClick(e));
    this.bindDrag();
  }
  get doc() { return this.app.active?.doc; }
  get viewer() { return this.app.active?.viewer; }
  setTab(t) {
    this.tab = t;
    this.el.querySelectorAll('[data-sb]').forEach((b) => b.classList.toggle('on', b.dataset.sb === t));
    this.thumbs.hidden = t !== 'pages';
    this.list.hidden = t !== 'annots';
    this.refresh();
  }
  refresh() {
    const doc = this.doc;
    if (!doc) { this.thumbs.innerHTML = ''; this.list.innerHTML = ''; return; }
    if (this.tab === 'pages') this.buildThumbs(); else this.buildList();
    const n = doc.pages.reduce((s, p) => s + p.annots.length, 0);
    this.el.querySelector('.count').textContent = n ? n : '';
  }
  onDocChange(kind) {
    if (kind === 'pages') { this.refresh(); return; }
    if (this.tab === 'pages') this.updateThumbAnnots(); else this.buildList();
    const n = this.doc.pages.reduce((s, p) => s + p.annots.length, 0);
    this.el.querySelector('.count').textContent = n ? n : '';
  }
  // ---------- miniatures
  buildThumbs() {
    const doc = this.doc;
    const tabState = this.app.active;
    tabState.thumbCache ||= new Map();
    this.io.disconnect();
    this.thumbs.innerHTML = doc.pages.map((p, i) => {
      const h = THUMB_W * (p.h / p.w);
      return `<div class="thumb" data-id="${p.id}" data-i="${i}" draggable="true">
        <div class="th-page" style="height:${h}px"><div class="th-img"></div><svg viewBox="0 0 ${p.w} ${p.h}" class="th-an"></svg>
          <div class="th-actions"><button data-act="rot-l" ${tip('Pivoter à gauche')}>${icon('rotL', 14)}</button><button data-act="rot-r" ${tip('Pivoter à droite')}>${icon('rotR', 14)}</button><button data-act="del" ${tip('Supprimer la page')}>${icon('trash', 14)}</button></div>
        </div><div class="th-num">${i + 1}</div></div>`;
    }).join('');
    this.thumbs.querySelectorAll('.thumb').forEach((t) => this.io.observe(t));
    this.updateThumbAnnots(true);
    this.markCurrent();
  }
  async renderThumb(el) {
    const p = this.doc?.pageById(el.dataset.id);
    if (!p) return;
    const key = `${p.src}:${p.index}:${p.rotation}`;
    const cache = this.app.active.thumbCache;
    const box = el.querySelector('.th-img');
    if (box.firstChild && box.dataset.key === key) return;
    let img = cache.get(key);
    if (!img) {
      img = (async () => {
        const pg = await this.doc.pdfPage(p);
        const dpr = window.devicePixelRatio || 1;
        const vp = pg.getViewport({ scale: (THUMB_W * dpr) / p.w, rotation: p.rotation });
        const c = document.createElement('canvas');
        c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
        await pg.render({ canvasContext: c.getContext('2d', { alpha: false }), viewport: vp, background: '#fff' }).promise;
        return c.toDataURL('image/jpeg', 0.85);
      })();
      cache.set(key, img);
    }
    const url = await img;
    if (!el.isConnected) return;
    box.dataset.key = key;
    box.innerHTML = `<img src="${url}" alt="">`;
  }
  updateThumbAnnots(force = false) {
    if (!this.doc) return;
    for (const el of this.thumbs.querySelectorAll('.thumb')) {
      const p = this.doc.pageById(el.dataset.id);
      if (!p) continue;
      const svg = el.querySelector('.th-an');
      if (!force && svg._annots === p.annots) continue;
      svg._annots = p.annots;
      svg.innerHTML = `<g style="mix-blend-mode:multiply">${p.annots.filter(isHighlightLayer).map((a) => annotSvg(a)).join('')}</g>${p.annots.filter((a) => !isHighlightLayer(a)).map((a) => annotSvg(a)).join('')}`;
    }
  }
  markCurrent() {
    const v = this.viewer;
    if (!v) return;
    this.thumbs.querySelectorAll('.thumb').forEach((t) => t.classList.toggle('current', +t.dataset.i === v.currentPage));
    const cur = this.thumbs.querySelector('.thumb.current');
    if (cur && this.tab === 'pages') {
      const body = this.el.querySelector('.sb-body');
      const r = cur.getBoundingClientRect(), b = body.getBoundingClientRect();
      if (r.top < b.top || r.bottom > b.bottom) body.scrollTo({ top: body.scrollTop + r.top - b.top - b.height / 3, behavior: 'smooth' });
    }
  }
  bindDrag() {
    let from = null;
    const clear = () => this.thumbs.querySelectorAll('.drop-before,.drop-after').forEach((t) => t.classList.remove('drop-before', 'drop-after'));
    this.thumbs.addEventListener('dragstart', (e) => {
      const t = e.target.closest('.thumb');
      if (!t) return;
      from = +t.dataset.i;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/stalis-page', String(from));
      t.classList.add('dragging');
    });
    this.thumbs.addEventListener('dragend', () => { from = null; clear(); this.thumbs.querySelectorAll('.dragging').forEach((t) => t.classList.remove('dragging')); });
    this.el.addEventListener('dragover', (e) => {
      const files = [...(e.dataTransfer.items || [])].some((it) => it.kind === 'file');
      if (from === null && !files) return;
      e.preventDefault();
      e.stopPropagation();
      clear();
      const t = e.target.closest('.thumb');
      if (t) { const r = t.getBoundingClientRect(); t.classList.add(e.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after'); }
    });
    this.el.addEventListener('dragleave', (e) => { if (!this.el.contains(e.relatedTarget)) clear(); });
    this.el.addEventListener('drop', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const t = this.thumbs.querySelector('.drop-before,.drop-after');
      let to = t ? +t.dataset.i + (t.classList.contains('drop-after') ? 1 : 0) : this.doc.pages.length;
      clear();
      if (from !== null) {
        if (to > from) to--;
        this.doc.movePage(from, to);
        from = null;
        return;
      }
      // PDF déposé dans le panneau : insertion à cet endroit
      for (const f of e.dataTransfer.files) {
        if (!/\.pdf$/i.test(f.name)) continue;
        const n = await this.doc.appendPdf(new Uint8Array(await f.arrayBuffer()), to);
        to += n;
        this.app.toast(`${n} page${n > 1 ? 's' : ''} ajoutée${n > 1 ? 's' : ''}`);
      }
    });
  }
  pageMenu(i, at) {
    const doc = this.doc;
    menu(at, [
      { label: 'Pivoter à droite', icon: 'rotR', run: () => doc.rotatePage(i, 90) },
      { label: 'Pivoter à gauche', icon: 'rotL', run: () => doc.rotatePage(i, -90) },
      { label: 'Dupliquer', icon: 'copy', run: () => doc.duplicatePage(i) },
      '-',
      { label: 'Insérer une page après', icon: 'pageAdd', sub: this.blankItems(i + 1) },
      { label: 'Insérer un PDF après…', icon: 'merge', run: () => this.app.mergePdf(i + 1) },
      '-',
      { label: 'Supprimer la page', icon: 'trash', danger: true, disabled: doc.pages.length <= 1, run: () => doc.deletePages([i]) },
    ]);
  }
  blankItems(at) {
    const ins = (style) => () => this.doc.insertBlank(at, style).then(() => this.viewer.scrollToPage(at));
    return [
      { label: 'Page blanche', run: ins('blank') },
      { label: 'Page lignée', run: ins('lined') },
      { label: 'Page quadrillée', run: ins('grid') },
      { label: 'Page à points', run: ins('dots') },
    ];
  }
  onClick(e) {
    const sb = e.target.closest('[data-sb]');
    if (sb) { this.setTab(sb.dataset.sb); return; }
    const act = e.target.closest('[data-act]')?.dataset.act;
    const th = e.target.closest('.thumb');
    if (!this.doc) return;
    if (act === 'add-page') { menu(e.target.closest('button'), this.blankItems((this.viewer?.currentPage ?? this.doc.pages.length - 1) + 1)); return; }
    if (act === 'merge') { this.app.mergePdf(this.doc.pages.length); return; }
    if (th) {
      const i = +th.dataset.i;
      if (act === 'rot-l') this.doc.rotatePage(i, -90);
      else if (act === 'rot-r') this.doc.rotatePage(i, 90);
      else if (act === 'del') { if (!this.doc.deletePages([i])) this.app.toast('Un document garde au moins une page.'); }
      else this.viewer.scrollToPage(i);
      return;
    }
    const row = e.target.closest('.an-row');
    if (row) {
      const p = this.doc.pageById(row.dataset.page);
      const a = p?.annots.find((x) => x.id === row.dataset.id);
      if (!a) return;
      if (act === 'an-del') { this.doc.change('Suppression', () => this.doc.removeAnnots(p, [a.id])); return; }
      this.app.setTool('select');
      this.viewer.select(p.id, [a.id]);
      const { bbox } = this.app.lib;
      this.viewer.revealRect(p.id, bbox(a), true);
    }
  }
  // ---------- liste des annotations
  buildList() {
    const doc = this.doc;
    if (!doc) return;
    let h = '';
    doc.pages.forEach((p, i) => {
      if (!p.annots.length) return;
      h += `<div class="an-page">Page ${i + 1}</div>`;
      for (const a of p.annots.slice().reverse()) {
        const d = describe(a);
        const color = a.color || '#888';
        h += `<div class="an-row" data-page="${p.id}" data-id="${a.id}"><span class="an-dot" style="--c:${color}"></span><span class="an-name">${esc(d.name)}</span><span class="an-text">${esc(d.text)}</span><button class="an-x" data-act="an-del" ${tip('Supprimer')}>${icon('trash', 14)}</button></div>`;
      }
    });
    this.list.innerHTML = h || `<div class="empty">${icon('list', 28)}<p>Aucune annotation pour l’instant.</p></div>`;
  }
}
export function bindSidebarContext(sidebar) {
  sidebar.thumbs.addEventListener('contextmenu', (e) => {
    const th = e.target.closest('.thumb');
    if (!th) return;
    e.preventDefault();
    sidebar.pageMenu(+th.dataset.i, { x: e.clientX, y: e.clientY });
  });
}

// ---------- recherche plein texte (insensible à la casse et aux accents)
const fold = (ch) => ch.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()[0] || ' ';
export class Search {
  constructor(app) {
    this.app = app;
    this.el = $('#searchbar');
    this.el.innerHTML = `${icon('search', 16)}<input placeholder="Rechercher dans le document" spellcheck="false"><span class="sr-count"></span>
      <button data-sr="prev" ${tip('Précédent', 'Maj+Entrée')}>${icon('chevUp', 16)}</button><button data-sr="next" ${tip('Suivant', 'Entrée')}>${icon('chevDown', 16)}</button><button data-sr="close">${icon('close', 16)}</button>`;
    this.input = this.el.querySelector('input');
    this.count = this.el.querySelector('.sr-count');
    this.hits = []; this.active = -1; this.token = 0;
    this.input.addEventListener('input', () => { clearTimeout(this.t); this.t = setTimeout(() => this.run(), 180); });
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); this.step(e.shiftKey ? -1 : 1); }
      if (e.key === 'Escape') { e.preventDefault(); this.close(); }
    });
    this.el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-sr]');
      if (!b) return;
      if (b.dataset.sr === 'close') this.close(); else this.step(b.dataset.sr === 'next' ? 1 : -1);
    });
  }
  open() {
    this.el.classList.add('open');
    this.input.focus(); this.input.select();
    if (this.input.value) this.run();
  }
  close() {
    this.el.classList.remove('open');
    this.hits = []; this.active = -1;
    this.app.active?.viewer?.setSearchHits([], -1);
    this.app.active?.viewer?.el.focus();
  }
  get isOpen() { return this.el.classList.contains('open'); }
  async index(doc) {
    const key = doc.pages.map((p) => `${p.src}:${p.index}:${p.rotation}`).join('|');
    if (doc._sIndex && doc._sIndexKey === key) return doc._sIndex;
    const out = [];
    for (const p of doc.pages) {
      const items = await doc.textItems(p);
      let text = '';
      const map = [];
      items.forEach((it, k) => {
        for (let c = 0; c < it.str.length; c++) { text += fold(it.str[c]); map.push([k, c]); }
        if (!it.str.endsWith(' ')) { text += ' '; map.push([k, -1]); }
      });
      out.push({ pageId: p.id, items, text, map });
    }
    doc._sIndex = out; doc._sIndexKey = key;
    return out;
  }
  async run() {
    const doc = this.app.active?.doc;
    const v = this.app.active?.viewer;
    if (!doc) return;
    const q = [...this.input.value].map(fold).join('').replace(/\s+/g, ' ');
    const token = ++this.token;
    if (!q.trim()) { this.hits = []; this.count.textContent = ''; v.setSearchHits([], -1); return; }
    this.count.textContent = '…';
    const idx = await this.index(doc);
    if (token !== this.token) return;
    const hits = [];
    for (const pg of idx) {
      let from = 0;
      for (;;) {
        const at = pg.text.indexOf(q, from);
        if (at < 0) break;
        from = at + 1;
        // regroupe les caractères par item -> rectangles
        const byItem = new Map();
        for (let k = at; k < at + q.length; k++) {
          const [it, c] = pg.map[k];
          if (c < 0) continue;
          const r = byItem.get(it) || [c, c + 1];
          r[0] = Math.min(r[0], c); r[1] = Math.max(r[1], c + 1);
          byItem.set(it, r);
        }
        const rects = [...byItem.entries()].map(([it, [a, b]]) => subRect(pg.items[it], a, b));
        if (rects.length) hits.push({ pageId: pg.pageId, rects });
      }
    }
    this.hits = hits;
    const cur = v.currentPage;
    const firstOnOrAfter = hits.findIndex((h) => doc.pages.findIndex((p) => p.id === h.pageId) >= cur);
    this.active = hits.length ? Math.max(0, firstOnOrAfter) : -1;
    this.show();
  }
  step(d) {
    if (!this.hits.length) { this.run(); return; }
    this.active = (this.active + d + this.hits.length) % this.hits.length;
    this.show();
  }
  show() {
    this.count.textContent = this.hits.length ? `${this.active + 1} / ${this.hits.length}` : 'Aucun résultat';
    this.el.classList.toggle('none', !this.hits.length);
    this.app.active?.viewer?.setSearchHits(this.hits, this.active);
  }
}
