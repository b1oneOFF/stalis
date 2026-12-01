// Stalis — application (renderer)
import { Doc } from './doc.js';
import { Viewer } from './viewer.js';
import { exportDocument, makeBlankPage, pdfjsLib } from './pdfio.js';
import { icon } from './icons.js';
import { uid, bbox, translated, FONTS, TEXT_PAD, LINE_H, annotSvg, describe } from './annots.js';
import { TOOLS, annotAt } from './tools.js';
import {
  $, esc, tip, toast, popover, closePopover, menu, renderToolbar, renderCtxbar, presetEditor, stampsPopover,
  signatureDialog, shortcutsDialog, initTooltips, PALETTE, HL_PALETTE, modalOpen, closeModal, pickPopover,
} from './ui.js';
import { Sidebar, Search, bindSidebarContext } from './panels.js';
import { printDialog } from './print.js';
import { scaleDialog, askCalibration } from './measureui.js';
import { ocrDialog, pagesWithoutText, runOcr } from './ocr.js';

const api = window.stalis;
const DEFAULT_PRESETS = [
  { id: 'p1', kind: 'pen', color: '#111318', width: 2, opacity: 1, pressure: true },
  { id: 'p2', kind: 'pen', color: '#2563eb', width: 2, opacity: 1, pressure: true },
  { id: 'p3', kind: 'pen', color: '#e5484d', width: 2.5, opacity: 1, pressure: true },
  { id: 'p4', kind: 'highlighter', color: '#ffe14d', width: 14, opacity: 0.4, pressure: false },
  { id: 'p5', kind: 'highlighter', color: '#7ee787', width: 14, opacity: 0.4, pressure: false },
];
const DEFAULT_STATE = {
  tool: 'pen', presetId: 'p1', lastShape: 'rect', lastPen: 'p1',
  shape: { color: '#e5484d', width: 2, dash: false, fill: null, fillOpacity: 0.25, radius: 0 },
  text: { size: 14, color: '#111318', font: 'sans', bold: false, align: 'left', bg: null, replaceColor: '#111318' },
  noteColor: '#ffd54a', autoShape: true, snapHighlight: true, place: null,
};
const SHAPES = ['rect', 'ellipse', 'line', 'arrow', 'polygon'];
const SHAPE_LABELS = { rect: ['Rectangle', 'R'], ellipse: ['Ellipse', 'O'], line: ['Ligne', 'L'], arrow: ['Flèche', 'A'], polygon: ['Polygone', 'G'] };

class App {
  constructor() {
    this.tabs = [];
    this.active = null;
    this.clipboard = null;
    this.editing = null;
    this.lib = { bbox };
  }
  async init() {
    const s = await api.settingsGet();
    this.settings = {
      presets: DEFAULT_PRESETS, recent: [], signatures: [], fingerDraw: false, eraserSize: 12, nightMode: false, sidebarOpen: true,
      ...s,
    };
    if (!this.settings.presets?.length) this.settings.presets = DEFAULT_PRESETS;
    this.state = { ...DEFAULT_STATE, ...(s.state || {}), place: null };
    this.state.shape = { ...DEFAULT_STATE.shape, ...(s.state?.shape || {}) };
    this.state.text = { ...DEFAULT_STATE.text, ...(s.state?.text || {}) };
    if (!['select', 'hand', 'pen', 'eraser', 'text', 'replace', 'note', 'measure', ...SHAPES].includes(this.state.tool)) this.state.tool = 'pen';
    if (!this.settings.presets.find((p) => p.id === this.state.presetId)) this.state.presetId = this.settings.presets[0].id;

    document.body.classList.toggle('night', !!this.settings.nightMode);
    document.body.classList.toggle('sidebar-open', !!this.settings.sidebarOpen);
    initTooltips();
    this.sidebar = new Sidebar(this);
    bindSidebarContext(this.sidebar);
    this.search = new Search(this);
    this.bindChrome();
    this.bindKeys();
    this.bindDrop();
    this.renderTabs();
    this.renderHome();
    this.refreshUI();
    setInterval(() => this.recoveryTick(), 4000);
    api.onOpenPath((p) => this.openPath(p));
    this.version = await api.appVersion?.();
    api.onUpdateStatus?.((s) => this.onUpdateStatus(s));
    api.onRequestClose(() => this.requestClose());
    for (const p of await api.getPendingOpen()) await this.openPath(p);
    this.checkRecovery();
  }

  // ---------- réglages
  saveSettings(patch) { Object.assign(this.settings, patch); return api.settingsSet(patch); }
  saveState() {
    clearTimeout(this._stT);
    this._stT = setTimeout(() => {
      const { place, ...rest } = this.state;
      api.settingsSet({ state: rest });
    }, 300);
  }
  savePresets() { this.saveSettings({ presets: this.settings.presets }); this.refreshUI(); }
  currentPreset() { return this.settings.presets.find((p) => p.id === this.state.presetId) || this.settings.presets[0]; }
  deletePreset(id) {
    if (this.settings.presets.length <= 1) return;
    this.settings.presets = this.settings.presets.filter((p) => p.id !== id);
    if (this.state.presetId === id) this.state.presetId = this.settings.presets[0].id;
    this.savePresets();
  }

  // ---------- outils
  setTool(tool, opts = {}) {
    this.commitEdit();
    const v = this.active?.viewer;
    if (v) {
      if (this.state.tool === 'polygon' && tool !== 'polygon' && v.poly) TOOLS.polygon.finish(v, false);
      if (v.mpoly && tool !== 'measure') TOOLS.measure.cancelAll(v);
      v.clearOverlays();
      v.el.style.cursor = '';
      if (tool !== 'select') { v.clearSelection(); if (v.textSel) v.setTextSel(null); }
    }
    this.state.tool = tool;
    if (tool !== 'place') this.state.place = null;
    if (SHAPES.includes(tool)) this.state.lastShape = tool;
    if (opts.presetId) { this.state.presetId = opts.presetId; const p = this.currentPreset(); if (p.kind === 'pen') this.state.lastPen = p.id; }
    document.body.dataset.tool = tool;
    this.saveState();
    this.refreshUI();
  }
  startPlace(place) {
    this.state.place = place;
    this.setTool('place');
    this.state.place = place;
    this.refreshUI();
  }
  placeSignature(sig) {
    const w = 150;
    this.startPlace({ group: 'sign', sticky: false, template: { type: 'sign', w, h: w / sig.ratio, strokes: sig.strokes, color: sig.color, width: sig.width * (w / 400) } });
  }
  refreshUI() {
    renderToolbar(this);
    renderCtxbar(this);
    document.body.dataset.tool = this.state.tool;
    const v = this.active?.viewer;
    $('#views').classList.toggle('forms-live', this.state.tool === 'select' || this.state.tool === 'hand');
    if (v) this.updateZoombar(v);
  }

  // ---------- onglets
  renderTabs() {
    const host = $('#tabs');
    host.innerHTML = `<button class="tab home${this.active ? '' : ' active'}" data-home ${tip('Accueil')}>${icon('planet', 17)}</button>` +
      this.tabs.map((t) => `<div class="tab${t === this.active ? ' active' : ''}" data-id="${t.doc.id}" title="${esc(t.doc.path || t.doc.name)}">
        <span class="tab-name">${esc(t.doc.name.replace(/\.pdf$/i, ''))}</span>
        <span class="tab-state${t.doc.dirty ? ' dirty' : ''}"><span class="dot"></span><button class="tab-x" data-close>${icon('close', 13)}</button></span></div>`).join('') +
      `<button class="tab-new" data-new ${tip('Ouvrir un PDF', 'Ctrl+O')}>${icon('plus', 16)}</button>`;
    document.title = this.active ? `${this.active.doc.name} — Stalis` : 'Stalis';
  }
  activate(tab) {
    this.commitEdit();
    closePopover();
    if (this.active === tab) return;
    if (this.active) this.active.view.classList.remove('active');
    this.active = tab;
    document.body.classList.toggle('has-doc', !!tab);
    if (tab) {
      tab.view.classList.add('active');
      tab.viewer.applyCamera();
      setTimeout(() => tab.viewer.el.focus({ preventScroll: true }), 0);
    } else this.renderHome();
    if (this.search.isOpen) this.search.close();
    this.renderTabs();
    this.sidebar.refresh();
    this.refreshUI();
  }
  addTab(doc) {
    const view = document.createElement('div');
    view.className = 'view';
    $('#views').appendChild(view);
    const tab = { doc, view };
    tab.viewer = new Viewer(doc, view, this);
    doc.on((kind) => {
      if (tab !== this.active) return;
      if (kind === 'change' || kind === 'saved') { this.renderTabsDebounced(); renderToolbar(this); }
      if (kind === 'pages') this.updateZoombar(tab.viewer);
      this.sidebar.onDocChange(kind);
      if (kind === 'change' && this.state.tool === 'select') renderCtxbar(this);
    });
    this.tabs.push(tab);
    this.activate(tab);
    return tab;
  }
  renderTabsDebounced() { clearTimeout(this._tabT); this._tabT = setTimeout(() => this.renderTabs(), 60); }
  async closeTab(tab, { ask = true } = {}) {
    this.commitEdit();
    if (ask && tab.doc.dirty) {
      this.activate(tab);
      const r = await api.confirm({ message: `Enregistrer les modifications de « ${tab.doc.name} » ?`, detail: 'Sinon, tes modifications seront perdues.', buttons: ['Enregistrer', 'Ne pas enregistrer', 'Annuler'], defaultId: 0, cancelId: 2, type: 'warning' });
      if (r === 2) return false;
      if (r === 0 && !(await this.save(tab))) return false;
    }
    api.recoveryClear(tab.doc.id);
    tab.viewer.destroy();
    tab.view.remove();
    const i = this.tabs.indexOf(tab);
    this.tabs.splice(i, 1);
    if (this.active === tab) { this.active = null; this.activate(this.tabs[Math.min(i, this.tabs.length - 1)] || null); }
    this.renderTabs();
    return true;
  }
  async requestClose() {
    for (const t of this.tabs.slice()) if (!(await this.closeTab(t))) return;
    api.confirmClose();
  }

  // ---------- fichiers
  async openDialog() {
    const paths = await api.openPdfDialog();
    for (const p of paths) await this.openPath(p);
  }
  async openPath(path) {
    const existing = this.tabs.find((t) => t.doc.path && t.doc.path.toLowerCase() === path.toLowerCase());
    if (existing) { this.activate(existing); return existing; }
    const busy = this.busy('Ouverture…');
    try {
      const f = await api.readFile(path);
      const doc = await Doc.open(new Uint8Array(f.data), f.name, path);
      const tab = this.addTab(doc);
      this.addRecent(doc);
      const restored = doc.pages.reduce((n, p) => n + p.annots.length, 0);
      this.suggestOcr(tab);
      if (restored) toast(`${restored} annotation${restored > 1 ? 's' : ''} Stalis rechargée${restored > 1 ? 's' : ''}, toujours modifiable${restored > 1 ? 's' : ''}`);
      return tab;
    } catch (e) {
      console.error(e);
      if (e?.name === 'PasswordException') toast('Ce PDF est protégé par un mot de passe : Stalis ne peut pas l’ouvrir.', { kind: 'error', ms: 5000 });
      else toast(`Impossible d’ouvrir ${path.split(/[\\/]/).pop()} : ${e.message || e}`, { kind: 'error', ms: 5000 });
    } finally { busy(); }
  }
  // ---------- mises à jour
  onUpdateStatus(s) {
    this.update = s;
    if (s.state === 'ready') {
      toast(`Stalis ${s.version} est prêt à être installé.`, { kind: 'ok', action: 'Redémarrer', onAction: () => this.installUpdate(), ms: 30000 });
    } else if (s.state === 'downloading' && this._manualCheck) {
      toast(`Mise à jour ${s.version} trouvée : téléchargement en cours…`);
    }
    this._manualCheck = false;
  }
  async checkUpdates() {
    this._manualCheck = true;
    const r = await api.updateCheck();
    if (r.state === 'none') toast(`Stalis est à jour (version ${r.version}).`, { kind: 'ok' });
    else if (r.state === 'dev') toast('Les mises à jour ne fonctionnent que dans l’app installée.');
    else if (r.state === 'error') toast(`Vérification impossible : ${r.message}`, { kind: 'error', ms: 5000 });
    else if (r.state === 'downloading') toast(`Mise à jour ${r.version} trouvée : téléchargement en cours…`);
    this._manualCheck = false;
  }
  // enregistre ou abandonne les documents modifiés, puis redémarre sur la nouvelle version
  async installUpdate() {
    this.commitEdit();
    for (const t of this.tabs.slice()) {
      if (!t.doc.dirty) continue;
      this.activate(t);
      const r = await api.confirm({ message: `Enregistrer « ${t.doc.name} » avant la mise à jour ?`, buttons: ['Enregistrer', 'Ne pas enregistrer', 'Annuler'], defaultId: 0, cancelId: 2, type: 'warning' });
      if (r === 2) return;
      if (r === 0 && !(await this.save(t))) return;
      api.recoveryClear(t.doc.id);
    }
    api.updateInstall();
  }

  // PDF scanné (pas de texte) : on propose l'OCR
  async suggestOcr(tab) {
    try {
      const empty = await pagesWithoutText(tab.doc);
      if (empty.length && empty.length >= Math.ceil(tab.doc.pages.length / 2)) {
        toast(`Ce PDF semble scanné (${empty.length} page${empty.length > 1 ? 's' : ''} sans texte).`, { action: 'Reconnaître le texte', onAction: () => { this.activate(tab); ocrDialog(this); }, ms: 8000 });
      }
    } catch { /* pas de texte lisible */ }
  }
  async openBytes(bytes, name) {
    const doc = await Doc.open(bytes, name, null);
    doc.version = 1; doc.dirty = true;
    return this.addTab(doc);
  }
  async newBlank() {
    const bytes = await makeBlankPage(595.28, 841.89, 'blank');
    const doc = await Doc.open(bytes, 'Sans titre.pdf', null);
    this.addTab(doc);
  }
  async save(tab = this.active, { as = false, flatten = false } = {}) {
    if (!tab) return false;
    this.commitEdit();
    const doc = tab.doc;
    let path = doc.path;
    if (as || flatten || !path) {
      const base = doc.name.replace(/\.pdf$/i, '');
      path = await api.saveDialog(flatten ? `${base} (aplati).pdf` : `${base}.pdf`);
      if (!path) return false;
    }
    const busy = this.busy(flatten ? 'Export…' : 'Enregistrement…');
    try {
      const bytes = await exportDocument(doc, { flatten });
      await api.writeFile(path, bytes);
      if (!flatten) {
        doc.path = path;
        doc.name = path.split(/[\\/]/).pop();
        doc.markSaved();
        api.recoveryClear(doc.id);
        this.addRecent(doc);
        this.renderTabs();
      }
      toast(flatten ? 'Copie aplatie exportée' : 'Enregistré', { kind: 'ok', action: 'Afficher', onAction: () => api.showInFolder(path) });
      return true;
    } catch (e) {
      console.error(e);
      toast(`Échec de l’enregistrement : ${e.message || e}`, { kind: 'error', ms: 6000 });
      return false;
    } finally { busy(); }
  }
  async mergePdf(at) {
    const doc = this.active?.doc;
    if (!doc) return;
    const paths = await api.openPdfDialog({ title: 'Ajouter un PDF' });
    for (const p of paths) {
      const f = await api.readFile(p);
      const n = await doc.appendPdf(new Uint8Array(f.data), at);
      this.active.viewer.scrollToPage(at);
      at += n;
      toast(`${n} page${n > 1 ? 's' : ''} ajoutée${n > 1 ? 's' : ''} depuis ${f.name}`);
    }
  }
  async addRecent(doc) {
    if (!doc.path) return;
    let thumb = '';
    try {
      const p = doc.pages[0];
      const pg = await doc.pdfPage(p);
      const vp = pg.getViewport({ scale: 220 / p.w, rotation: p.rotation });
      const c = document.createElement('canvas');
      c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
      await pg.render({ canvasContext: c.getContext('2d', { alpha: false }), viewport: vp, background: '#fff' }).promise;
      thumb = c.toDataURL('image/jpeg', 0.72);
    } catch { /* pas de miniature */ }
    const recent = (this.settings.recent || []).filter((r) => r.path.toLowerCase() !== doc.path.toLowerCase());
    recent.unshift({ path: doc.path, name: doc.name, time: Date.now(), pages: doc.pages.length, thumb });
    this.saveSettings({ recent: recent.slice(0, 12) });
    if (!this.active) this.renderHome();
  }
  busy(label) {
    const el = $('#busy');
    el.querySelector('span').textContent = label;
    const t = setTimeout(() => el.classList.add('show'), 180);
    return () => { clearTimeout(t); el.classList.remove('show'); };
  }

  // ---------- accueil
  renderHome() {
    const rec = this.settings.recent || [];
    const ago = (t) => {
      const d = (Date.now() - t) / 1000;
      if (d < 60) return 'à l’instant';
      if (d < 3600) return `il y a ${Math.floor(d / 60)} min`;
      if (d < 86400) return `il y a ${Math.floor(d / 3600)} h`;
      if (d < 86400 * 7) return `il y a ${Math.floor(d / 86400)} j`;
      return new Date(t).toLocaleDateString('fr-FR');
    };
    $('#home').innerHTML = `
      <div class="home-inner">
        <div class="hero">
          <div class="orbit"><div class="ring r1"></div><div class="ring r2"></div><div class="core"></div><div class="moon"></div></div>
          <h1>Stalis</h1>
          <p>Annote, signe et modifie tes PDF.</p>
          <div class="hero-actions">
            <button class="btn big" data-home="open">${icon('folder', 18)} Ouvrir un PDF</button>
            <button class="btn big ghost" data-home="blank">${icon('file', 18)} Nouvelle page blanche</button>
          </div>
          <div class="drop-hint">ou glisse un PDF n’importe où dans la fenêtre</div>
        </div>
        <div id="recovery-slot"></div>
        ${rec.length ? `<div class="recent"><div class="recent-head"><h2>Récents</h2><button class="link" data-home="clear-recent">Effacer la liste</button></div>
          <div class="recent-grid">${rec.map((r, i) => `<button class="rc" data-recent="${i}" title="${esc(r.path)}">
            <div class="rc-thumb">${r.thumb ? `<img src="${r.thumb}" alt="">` : icon('file', 30)}</div>
            <div class="rc-name">${esc(r.name.replace(/\.pdf$/i, ''))}</div><div class="rc-meta">${r.pages ? `${r.pages} p. · ` : ''}${ago(r.time)}</div></button>`).join('')}</div></div>` : ''}
      </div>`;
    if (this._recovery?.length) this.showRecoveryBanner();
  }
  async checkRecovery() {
    const list = await api.recoveryList();
    this._recovery = list.filter((r) => !this.tabs.some((t) => t.doc.id === r.id));
    if (this._recovery.length) this.showRecoveryBanner();
  }
  showRecoveryBanner() {
    const slot = $('#recovery-slot');
    if (!slot) return;
    const names = this._recovery.map((r) => { try { return JSON.parse(r.json).name; } catch { return '?'; } });
    slot.innerHTML = `<div class="recovery">${icon('restore', 20)}<div><b>Stalis a été fermé sans enregistrer ${names.length > 1 ? `${names.length} documents` : `« ${esc(names[0])} »`}.</b><span>Tes annotations ont été saustalisrdées automatiquement.</span></div>
      <button class="btn small" data-home="restore">Restaurer</button><button class="btn small ghost" data-home="discard">Ignorer</button></div>`;
  }
  async restoreRecovery() {
    const list = this._recovery || [];
    this._recovery = [];
    for (const r of list) {
      try {
        const doc = await Doc.restore(r.json, (name) => api.recoveryBlob(r.id, name));
        await api.recoveryClear(r.id);
        this.addTab(doc);
      } catch (e) { console.error(e); toast('Un document n’a pas pu être restauré', { kind: 'error' }); }
    }
  }
  async recoveryTick() {
    for (const t of this.tabs) {
      const d = t.doc;
      if (d.version === d.recoveryVersion) continue;
      d.recoveryVersion = d.version;
      if (!d.dirty) { api.recoveryClear(d.id); continue; }
      const blobs = {};
      for (const s of d.sources.values()) if (!s.recWritten) { blobs[s.blobName] = s.bytes; s.recWritten = true; }
      try { await api.recoveryWrite(d.id, d.recoveryState(), blobs); } catch (e) { console.warn('autosave', e); }
    }
  }

  // ---------- barres
  updateZoombar(v) {
    if (v !== this.active?.viewer) return;
    const zb = $('#zoombar');
    zb.querySelector('.zb-pct').textContent = `${Math.round(v.s * 75)} %`;
    const inp = zb.querySelector('.zb-page');
    if (document.activeElement !== inp) inp.value = v.currentPage + 1;
    zb.querySelector('.zb-total').textContent = `/ ${v.doc.pages.length}`;
  }
  onViewerCamera(v) {
    if (this._camRaf) return;
    this._camRaf = requestAnimationFrame(() => { this._camRaf = 0; this.updateZoombar(v); this.positionNotePop(); });
  }
  onPageChange(v) { this.updateZoombar(v); if (v === this.active?.viewer) { this.sidebar.markCurrent(); if (this.state.tool === 'measure') renderCtxbar(this); } }
  onSelection(v) { if (v === this.active?.viewer) renderCtxbar(this); }
  onFormEdited(v) { v.doc.touch(); }
  closeTransient() { /* popovers fermés via pointerdown global */ }
  flash(msg) {
    const el = $('#flash');
    el.textContent = msg;
    el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  }
  toast(msg, o) { toast(msg, o); }

  // ---------- échantillonnage de la couleur de fond (pour masquer du texte)
  sampleBg(pv, r) {
    const c = pv.base;
    if (!pv.q || !c.width) return '#ffffff';
    const q = pv.q;
    const x0 = Math.max(0, Math.floor((r.x - 3) * q)), y0 = Math.max(0, Math.floor((r.y - 3) * q));
    const x1 = Math.min(c.width, Math.ceil((r.x + r.w + 3) * q)), y1 = Math.min(c.height, Math.ceil((r.y + r.h + 3) * q));
    if (x1 <= x0 || y1 <= y0) return '#ffffff';
    const data = c.getContext('2d').getImageData(x0, y0, x1 - x0, y1 - y0).data;
    const W = x1 - x0, H = y1 - y0;
    const hist = new Map();
    const add = (x, y) => {
      const i = (y * W + x) * 4;
      const k = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
      const e = hist.get(k) || [0, 0, 0, 0];
      e[0]++; e[1] += data[i]; e[2] += data[i + 1]; e[3] += data[i + 2];
      hist.set(k, e);
    };
    for (let x = 0; x < W; x++) { add(x, 0); add(x, H - 1); add(x, Math.min(H - 1, 1)); }
    for (let y = 0; y < H; y++) { add(0, y); add(W - 1, y); }
    // aussi l'intérieur : la couleur dominante est en général le fond
    for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 3) add(x, y);
    let best = null;
    for (const e of hist.values()) if (!best || e[0] > best[0]) best = e;
    const hx = (v) => Math.round(v / best[0]).toString(16).padStart(2, '0');
    return `#${hx(best[1])}${hx(best[2])}${hx(best[3])}`;
  }

  // ---------- édition de texte en place
  editText(v, pageId, id, isNew = false, selectAll = false) {
    this.commitEdit();
    const page = v.doc.pageById(pageId);
    const a = page?.annots.find((x) => x.id === id);
    if (!a) return;
    const pv = v.pvs.get(pageId);
    const ta = document.createElement('textarea');
    ta.className = 'text-editor';
    ta.spellcheck = false;
    ta.value = a.text || '';
    pv.el.appendChild(ta);
    this.editing = { v, pageId, id, isNew, ta, annot: { ...a } };
    this.styleEditor();
    v.editingId = id;
    v.clearSelection();
    v.renderAnnots(pv, page, true);
    ta.addEventListener('input', () => this.autosizeEditor());
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); this.commitEdit(); }
    });
    ta.addEventListener('blur', () => setTimeout(() => {
      if (!this.editing || this.editing.ta !== ta) return;
      if ($('#ctxbar').contains(document.activeElement)) return;
      this.commitEdit();
    }, 0));
    ta.addEventListener('pointerdown', (e) => e.stopPropagation());
    setTimeout(() => { ta.focus({ preventScroll: true }); if (selectAll) ta.select(); else ta.setSelectionRange(ta.value.length, ta.value.length); }, 0);
    renderCtxbar(this);
  }
  styleEditor() {
    const E = this.editing;
    if (!E) return;
    const a = E.annot;
    Object.assign(E.ta.style, {
      left: `${a.x}px`, top: `${a.y}px`, width: `${a.w}px`,
      font: `${a.bold ? 'bold ' : ''}${a.size}px/${LINE_H} ${FONTS[a.font || 'sans'].css}`,
      padding: `${TEXT_PAD}px`, color: a.color, textAlign: a.align || 'left',
      background: a.bg || 'transparent', minHeight: `${Math.max(a.h || 0, a.size * LINE_H + TEXT_PAD * 2)}px`,
      border: a.border ? `2px solid ${a.color}` : '',
    });
    this.autosizeEditor();
  }
  autosizeEditor() {
    const ta = this.editing?.ta;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${ta.scrollHeight + 2}px`;
  }
  commitEdit() {
    const E = this.editing;
    if (!E) return;
    this.editing = null;
    const text = E.ta.value.replace(/\s+$/, '');
    E.ta.remove();
    E.v.editingId = null;
    const doc = E.v.doc;
    const page = doc.pageById(E.pageId);
    const cur = page?.annots.find((x) => x.id === E.id);
    if (cur) {
      const next = { ...cur, ...E.annot, text, id: cur.id, x: cur.x, y: cur.y, w: cur.w };
      const changed = JSON.stringify(next) !== JSON.stringify(cur);
      if (!text && !cur.bg) {
        if (E.isNew) { doc.undo(); doc.redoStack.pop(); }
        else doc.change('Texte supprimé', () => doc.removeAnnots(page, [cur.id]));
      } else if (E.isNew) doc.amend(() => doc.replaceAnnot(page, next));
      else if (changed) doc.change('Texte modifié', () => doc.replaceAnnot(page, next));
    }
    const pv = E.v.pvs.get(E.pageId);
    if (pv && page) E.v.renderAnnots(pv, doc.pageById(E.pageId), true);
    renderCtxbar(this);
    renderToolbar(this);
  }

  // ---------- notes
  openNote(v, pageId, id, isNew = false) {
    const page = v.doc.pageById(pageId);
    const a = page?.annots.find((x) => x.id === id);
    if (!a) return;
    const colors = ['#ffd54a', '#7ee787', '#7cc4ff', '#ff8fc7', '#c4a7ff', '#ffb340'];
    let color = a.color;
    const pop = popover(null, `<div class="note-pop">
      <textarea placeholder="Écris ta note…">${esc(a.text || '')}</textarea>
      <div class="np-foot"><div class="np-colors">${colors.map((c) => `<button class="sw${c === color ? ' on' : ''}" style="--c:${c}" data-c="${c}"></button>`).join('')}</div>
      <button class="tg danger" data-del ${tip('Supprimer la note')}>${icon('trash', 16)}</button></div></div>`, {
      cls: 'note-popover', at: { x: 0, y: 0 },
      onClose: () => {
        this._notePop = null;
        const txt = pop.querySelector('textarea').value;
        if (pop._deleted) return;
        const p = v.doc.pageById(pageId);
        const cur = p?.annots.find((x) => x.id === id);
        if (!cur) return;
        if (isNew && !txt.trim()) { v.doc.undo(); v.doc.redoStack.pop(); return; }
        const next = { ...cur, text: txt, color };
        if (JSON.stringify(next) === JSON.stringify(cur)) return;
        if (isNew) v.doc.amend(() => v.doc.replaceAnnot(p, next)); else v.doc.change('Note modifiée', () => v.doc.replaceAnnot(p, next));
      },
    });
    this._notePop = { pop, v, pageId, id };
    this.positionNotePop();
    const ta = pop.querySelector('textarea');
    ta.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') closePopover(); });
    pop.addEventListener('click', (e) => {
      const c = e.target.closest('[data-c]');
      if (c) { color = c.dataset.c; pop.querySelectorAll('[data-c]').forEach((b) => b.classList.toggle('on', b === c)); ta.focus(); }
      if (e.target.closest('[data-del]')) {
        pop._deleted = true;
        const p = v.doc.pageById(pageId);
        if (isNew) { v.doc.undo(); v.doc.redoStack.pop(); } else v.doc.change('Note supprimée', () => v.doc.removeAnnots(p, [id]));
        closePopover();
      }
    });
    setTimeout(() => ta.focus(), 0);
  }
  positionNotePop() {
    const N = this._notePop;
    if (!N || !N.pop.isConnected) return;
    const pv = N.v.pvs.get(N.pageId);
    const a = N.v.doc.pageById(N.pageId)?.annots.find((x) => x.id === N.id);
    if (!pv || !a) return;
    const b = N.v.el.getBoundingClientRect();
    const sx = b.left + N.v.tx + (pv.x + a.x + 26) * N.v.s, sy = b.top + N.v.ty + (pv.y + a.y) * N.v.s;
    const w = N.pop.offsetWidth, h = N.pop.offsetHeight;
    N.pop.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, sx + 6))}px`;
    N.pop.style.top = `${Math.max(48, Math.min(window.innerHeight - h - 8, sy - 8))}px`;
  }

  // ---------- images
  async loadImage(blobOrBytes, mime) {
    const blob = blobOrBytes instanceof Blob ? blobOrBytes : new Blob([blobOrBytes], { type: mime || 'image/png' });
    const bmp = await createImageBitmap(blob);
    const max = 2200;
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    const ctx = c.getContext('2d');
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    // transparence ? PNG ; sinon JPEG (plus léger)
    let alpha = false;
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    for (let i = 3; i < d.length; i += 4 * 7) if (d[i] < 250) { alpha = true; break; }
    const src = alpha || blob.type === 'image/png' && c.width * c.height < 400000 ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.9);
    return { src, w: c.width, h: c.height };
  }
  imageTemplate(img) {
    const k = Math.min(1, 260 / img.w, 260 / img.h);
    return { type: 'image', src: img.src, w: img.w * k, h: img.h * k };
  }
  async insertImageDialog() {
    if (!this.active) return;
    const f = await api.openImageDialog();
    if (!f) return;
    try {
      const img = await this.loadImage(new Uint8Array(f.data), /\.png$/i.test(f.name) ? 'image/png' : undefined);
      this.startPlace({ group: 'image', sticky: false, template: this.imageTemplate(img) });
      toast('Clique sur la page pour placer l’image');
    } catch (e) { toast('Image illisible', { kind: 'error' }); }
  }
  // point au centre de l'écran, sur la page courante
  viewCenter(v) {
    const page = v.doc.pages[v.currentPage];
    const pv = v.pvs.get(page.id);
    const b = v.el.getBoundingClientRect();
    let [x, y] = v.local(pv, b.left + v.vw / 2, b.top + v.vh / 2);
    x = Math.max(30, Math.min(page.w - 30, x)); y = Math.max(30, Math.min(page.h - 30, y));
    return { page, pv, x, y };
  }
  addAnnotAt(v, page, a, x, y) {
    const b = bbox(a);
    const moved = translated(a, x - b.x - b.w / 2, y - b.y - b.h / 2);
    v.doc.addAnnot(page, moved, 'Insertion');
    this.setTool('select');
    v.select(page.id, [moved.id]);
  }

  askCalibration(v, page, lenPt) { askCalibration(this, v, page, lenPt); }

  // ---------- texte du PDF sélectionné
  copyTextSel() {
    const info = this.active?.viewer?.textSelInfo();
    if (!info) return false;
    navigator.clipboard.writeText(info.text).then(() => this.flash('Texte copié'), () => toast('Impossible de copier', { kind: 'error' }));
    return true;
  }
  markupTextSel(mode) {
    const v = this.active?.viewer;
    const info = v?.textSelInfo();
    if (!info) return;
    const hl = this.currentPreset().kind === 'highlighter' ? this.currentPreset() : this.settings.presets.find((p) => p.kind === 'highlighter');
    const color = mode === 'highlight' ? (hl?.color || '#ffe14d') : mode === 'underline' ? '#2563eb' : '#e5484d';
    const a = { id: uid(), type: 'highlight', mode, color, opacity: mode === 'highlight' ? Math.min(0.55, hl?.opacity ?? 0.45) : 1, rects: info.rects };
    v.doc.addAnnot(info.page, a, { highlight: 'Surlignage', underline: 'Soulignement', strike: 'Texte barré' }[mode]);
    v.setTextSel(null);
  }

  // ---------- presse-papiers et sélection
  copySelection(cut = false) {
    const v = this.active?.viewer;
    const sel = v?.selectedAnnots();
    if (!sel?.length) return false;
    this.clipboard = { annots: sel.map((a) => ({ ...a })), n: 0 };
    // vide le presse-papiers système : une image collée ensuite sera forcément plus récente
    navigator.clipboard?.writeText?.('').catch(() => {});
    if (cut) this.deleteSelection();
    return true;
  }
  pasteInternal() {
    const v = this.active?.viewer;
    if (!v || !this.clipboard) return;
    const c = this.clipboard;
    c.n++;
    const page = v.doc.pages[v.currentPage];
    const off = 14 * c.n;
    const copies = c.annots.map((a) => ({ ...translated(a, off, off), id: uid() }));
    v.doc.change('Coller', () => v.doc.annotsOf(page).push(...copies));
    this.setTool('select');
    v.select(page.id, copies.map((a) => a.id));
  }
  duplicateSelection() {
    const v = this.active?.viewer;
    const sel = v?.selectedAnnots();
    if (!sel?.length) return;
    const page = v.doc.pageById(v.selection.pageId);
    const copies = sel.map((a) => ({ ...translated(a, 14, 14), id: uid() }));
    v.doc.change('Dupliquer', () => v.doc.annotsOf(page).push(...copies));
    v.select(page.id, copies.map((a) => a.id));
  }
  deleteSelection() {
    const v = this.active?.viewer;
    const sel = v?.selectedAnnots();
    if (!sel?.length) return;
    const page = v.doc.pageById(v.selection.pageId);
    v.doc.change('Suppression', () => v.doc.removeAnnots(page, sel.map((a) => a.id)));
    v.clearSelection();
  }
  reorderSelection(front) {
    const v = this.active?.viewer;
    const sel = v?.selectedAnnots();
    if (!sel?.length) return;
    const page = v.doc.pageById(v.selection.pageId);
    const ids = new Set(sel.map((a) => a.id));
    v.doc.change(front ? 'Premier plan' : 'Arrière-plan', () => {
      const rest = page.annots.filter((a) => !ids.has(a.id));
      page.annots = front ? rest.concat(sel) : sel.concat(rest);
      v.doc.annotsOf(page);
    });
  }
  nudge(dx, dy) {
    const v = this.active?.viewer;
    const sel = v?.selectedAnnots();
    if (!sel?.length) return false;
    const page = v.doc.pageById(v.selection.pageId);
    const now = performance.now();
    const fn = () => sel.forEach((a) => v.doc.replaceAnnot(page, translated(a, dx, dy)));
    // les appuis rapprochés forment une seule étape d'annulation
    if (now - (this._nudgeT || 0) < 800) v.doc.amend(fn); else v.doc.change('Décaler', fn);
    this._nudgeT = now;
    return true;
  }
  // applique une modification aux objets sélectionnés ; « live » = slider en cours (fusionne)
  applySel(fn, live = false) {
    const v = this.active?.viewer;
    const sel = v?.selectedAnnots();
    if (!sel?.length) return;
    const page = v.doc.pageById(v.selection.pageId);
    const run = () => sel.forEach((a) => { const b = fn({ ...a }); if (b) v.doc.replaceAnnot(page, b); });
    if (live && this._sliderOpen) v.doc.amend(run);
    else { v.doc.change('Style', run); this._sliderOpen = live; }
  }

  // ---------- liaisons d'interface
  bindChrome() {
    $('#titlebar').addEventListener('click', (e) => {
      if (e.target.closest('[data-home]')) { this.activate(null); return; }
      if (e.target.closest('[data-new]')) { this.openDialog(); return; }
      const t = e.target.closest('.tab[data-id]');
      if (!t) return;
      const tab = this.tabs.find((x) => x.doc.id === t.dataset.id);
      if (e.target.closest('[data-close]')) this.closeTab(tab); else this.activate(tab);
    });
    $('#titlebar').addEventListener('auxclick', (e) => {
      const t = e.target.closest('.tab[data-id]');
      if (t && e.button === 1) this.closeTab(this.tabs.find((x) => x.doc.id === t.dataset.id));
    });
    $('#home').addEventListener('click', (e) => {
      const h = e.target.closest('[data-home]')?.dataset.home;
      if (h === 'open') this.openDialog();
      if (h === 'blank') this.newBlank();
      if (h === 'restore') this.restoreRecovery();
      if (h === 'discard') { (this._recovery || []).forEach((r) => api.recoveryClear(r.id)); this._recovery = []; $('#recovery-slot').innerHTML = ''; }
      if (h === 'clear-recent') { this.saveSettings({ recent: [] }); this.renderHome(); }
      const r = e.target.closest('[data-recent]');
      if (r) {
        const item = this.settings.recent[+r.dataset.recent];
        api.fileExists(item.path).then((ok) => {
          if (ok) this.openPath(item.path);
          else { toast('Ce fichier a été déplacé ou supprimé', { kind: 'error' }); this.saveSettings({ recent: this.settings.recent.filter((x) => x !== item) }); this.renderHome(); }
        });
      }
    });

    // barre d'outils
    const tb = $('#toolbar');
    tb.addEventListener('click', (e) => {
      const pr = e.target.closest('[data-preset]');
      if (pr) {
        const id = pr.dataset.preset;
        if (this.state.tool === 'pen' && this.state.presetId === id && e.detail === 1) { presetEditor(this, pr, this.currentPreset()); return; }
        this.setTool('pen', { presetId: id });
        return;
      }
      const btn = e.target.closest('button');
      if (!btn || btn.disabled) return;
      const act = btn.dataset.act;
      if (act === 'shapes') {
        menu(btn, SHAPES.map((s) => ({ label: SHAPE_LABELS[s][0], icon: s, key: SHAPE_LABELS[s][1], run: () => this.setTool(s) })));
        return;
      }
      if (btn.dataset.tool) { this.setTool(btn.dataset.tool); return; }
      if (act === 'sidebar') this.toggleSidebar();
      if (act === 'add-preset') {
        const used = new Set(this.settings.presets.map((p) => p.color));
        const color = PALETTE.find((c) => !used.has(c) && c !== '#ffffff') || '#8b5cf6';
        const p = { id: uid('p'), kind: 'pen', color, width: 2, opacity: 1, pressure: true };
        this.settings.presets.push(p);
        this.savePresets();
        this.setTool('pen', { presetId: p.id });
        setTimeout(() => presetEditor(this, tb.querySelector(`[data-preset="${p.id}"]`), p), 0);
      }
      if (act === 'measure') {
        const kinds = [['distance', 'Distance', 'ruler'], ['path', 'Longueur (polyligne)', 'path'], ['area', 'Surface', 'area']];
        menu(btn, [
          ...kinds.map(([k, label, ic]) => ({ label, icon: ic, key: k === 'distance' ? 'M' : '', run: () => { this.state.measureKind = k; this.setTool('measure'); } })),
          '-',
          { label: 'Échelle de la page…', icon: 'scale', run: () => scaleDialog(this) },
          { label: 'Étalonner sur une cote…', icon: 'ruler', run: () => this.setTool('calibrate') },
        ]);
        return;
      }
      if (act === 'stamps') stampsPopover(this, btn);
      if (act === 'sign') signatureDialog(this);
      if (act === 'image') this.insertImageDialog();
      if (act === 'undo') this.undo();
      if (act === 'redo') this.redo();
      if (act === 'search') this.search.open();
      if (act === 'menu') this.mainMenu(btn);
    });
    tb.addEventListener('contextmenu', (e) => {
      const pr = e.target.closest('[data-preset]');
      if (!pr) return;
      e.preventDefault();
      const p = this.settings.presets.find((x) => x.id === pr.dataset.preset);
      presetEditor(this, pr, p);
    });
    tb.addEventListener('dblclick', (e) => {
      const pr = e.target.closest('[data-preset]');
      if (pr) presetEditor(this, pr, this.settings.presets.find((x) => x.id === pr.dataset.preset));
    });

    // barre contextuelle
    const cb = $('#ctxbar');
    cb.addEventListener('mousedown', (e) => {
      if (this.editing && !e.target.closest('input,select')) e.preventDefault();
    });
    cb.addEventListener('click', (e) => {
      const pk = e.target.closest('[data-pick]');
      if (pk) { pickPopover(pk, (act, v) => this.ctxAction(act, v, false)); return; }
      const t = e.target.closest('[data-act]');
      if (!t || t.tagName === 'INPUT' || t.tagName === 'SELECT') return;
      this.ctxAction(t.dataset.act, t.dataset.v, false);
    });
    cb.addEventListener('input', (e) => {
      const t = e.target;
      if (!t.dataset.act) return;
      if (t.type === 'range') { const o = t.parentElement.querySelector('output'); if (o) o.textContent = t.value + (o.textContent.endsWith('%') ? '%' : ''); }
      if (t.tagName === 'SELECT' || t.dataset.act.endsWith('size-in')) return;
      this.ctxAction(t.dataset.act, t.value, true);
    });
    cb.addEventListener('change', (e) => {
      const t = e.target;
      if (!t.dataset.act) return;
      this._sliderOpen = false;
      if (t.tagName === 'SELECT' || t.dataset.act.endsWith('size-in') || t.type === 'color') this.ctxAction(t.dataset.act, t.value, false);
      if (t.type === 'range') renderCtxbar(this);
    });
    cb.addEventListener('keydown', (e) => {
      if (e.target.dataset.act?.endsWith('size-in') && e.key === 'Enter') { e.target.blur(); }
      e.stopPropagation();
    });

    // barre de zoom
    const zb = $('#zoombar');
    zb.innerHTML = `<input class="zb-page" inputmode="numeric"><span class="zb-total"></span><span class="sep"></span>
      <button data-z="out" ${tip('Dézoomer', 'Ctrl+−')}>${icon('minus', 16)}</button><button class="zb-pct" data-z="menu"></button><button data-z="in" ${tip('Zoomer', 'Ctrl++')}>${icon('plus', 16)}</button>
      <span class="sep"></span><button data-z="fitw" ${tip('Pleine largeur', 'Ctrl+1')}>${icon('fitW', 16)}</button><button data-z="fitp" ${tip('Page entière', 'Ctrl+2')}>${icon('fit', 16)}</button>`;
    zb.addEventListener('click', (e) => {
      const v = this.active?.viewer;
      const z = e.target.closest('[data-z]')?.dataset.z;
      if (!v || !z) return;
      if (z === 'in') v.zoomBy(1.25);
      if (z === 'out') v.zoomBy(0.8);
      if (z === 'fitw') v.fitWidth();
      if (z === 'fitp') v.fitPage();
      if (z === 'menu') menu(e.target.closest('button'), [50, 75, 100, 125, 150, 200, 300, 400].map((p) => ({ label: `${p} %`, run: () => v.animateZoom(p / 75) })));
    });
    const pin = zb.querySelector('.zb-page');
    pin.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { const n = parseInt(pin.value, 10); if (n >= 1) this.active?.viewer.scrollToPage(Math.min(n, this.active.doc.pages.length) - 1); pin.blur(); }
      if (e.key === 'Escape') pin.blur();
    });
    pin.addEventListener('focus', () => pin.select());
  }
  toggleSidebar() {
    this.saveSettings({ sidebarOpen: !this.settings.sidebarOpen });
    document.body.classList.toggle('sidebar-open', this.settings.sidebarOpen);
    renderToolbar(this);
    setTimeout(() => this.active?.viewer.applyCamera(), 220);
  }
  mainMenu(anchor) {
    const doc = this.active?.doc;
    const tg = (label, key, extra = {}) => ({ label, checked: !!this.settings[key], run: () => { this.saveSettings({ [key]: !this.settings[key] }); if (key === 'nightMode') document.body.classList.toggle('night', this.settings.nightMode); }, ...extra });
    menu(anchor, [
      { label: 'Ouvrir…', icon: 'folder', key: 'Ctrl+O', run: () => this.openDialog() },
      { label: 'Nouvelle page blanche', icon: 'file', run: () => this.newBlank() },
      '-',
      { label: 'Enregistrer', icon: 'save', key: 'Ctrl+S', disabled: !doc, run: () => this.save() },
      { label: 'Enregistrer sous…', key: 'Ctrl+Maj+S', disabled: !doc, run: () => this.save(this.active, { as: true }) },
      { label: 'Exporter une copie aplatie…', icon: 'external', disabled: !doc, run: () => this.save(this.active, { flatten: true }) },
      { label: 'Imprimer…', icon: 'printer', key: 'Ctrl+P', disabled: !doc, run: () => printDialog(this) },
      { label: 'Afficher dans le dossier', disabled: !doc?.path, run: () => api.showInFolder(doc.path) },
      '-',
      { label: 'Ajouter un PDF à la fin…', icon: 'merge', disabled: !doc, run: () => this.mergePdf(doc.pages.length) },
      { label: 'Reconnaître le texte (OCR)…', icon: 'ocr', disabled: !doc, run: () => ocrDialog(this) },
      '-',
      { header: 'Préférences' },
      tg('Pages en mode nuit', 'nightMode'),
      tg('Dessiner au doigt (écran tactile)', 'fingerDraw'),
      { label: 'Formes auto au maintien', checked: this.state.autoShape, run: () => { this.state.autoShape = !this.state.autoShape; this.saveState(); this.refreshUI(); } },
      { label: 'Surligneur aimanté au texte', checked: this.state.snapHighlight, run: () => { this.state.snapHighlight = !this.state.snapHighlight; this.saveState(); this.refreshUI(); } },
      '-',
      { label: 'Raccourcis clavier', icon: 'keyboard', key: '?', run: () => shortcutsDialog() },
      this.update?.state === 'ready'
        ? { label: `Installer Stalis ${this.update.version} et redémarrer`, icon: 'update', run: () => this.installUpdate() }
        : { label: `Rechercher des mises à jour${this.version ? ` · v${this.version}` : ''}`, icon: 'update', run: () => this.checkUpdates() },
    ]);
  }
  undo() {
    this.commitEdit();
    const v = this.active?.viewer;
    const l = this.active?.doc.undo();
    if (l) { v.clearSelection(); this.flash(`Annulé · ${l}`); }
    renderToolbar(this);
  }
  redo() {
    const v = this.active?.viewer;
    const l = this.active?.doc.redo();
    if (l) { v.clearSelection(); this.flash(`Rétabli · ${l}`); }
    renderToolbar(this);
  }

  // actions de la barre contextuelle
  ctxAction(act, val, live) {
    const st = this.state;
    const p = this.currentPreset();
    const num = (x) => parseFloat(x);
    const E = this.editing;
    const textTarget = (prefix) => {
      if (prefix === 'edit') return E?.annot;
      if (prefix === 'text') return st.text;
      return null;
    };
    const m = act.match(/^(edit|text|sel-text)-(font|size|size-in|bold|align-left|align-center|align-right|color|bg)$/);
    if (m) {
      const [, prefix, prop] = m;
      const change = (t) => {
        if (prop === 'font') t.font = val;
        if (prop === 'size') t.size = Math.max(4, Math.min(200, Math.round((t.size + num(val)) * 2) / 2));
        if (prop === 'size-in') { const n = num(String(val).replace(',', '.')); if (n > 2) t.size = Math.min(200, n); }
        if (prop === 'bold') t.bold = !t.bold;
        if (prop.startsWith('align')) t.align = prop.slice(6);
        if (prop === 'color' && val) t.color = val;
        if (prop === 'bg') t.bg = val || null;
        return t;
      };
      if (prefix === 'sel-text') this.applySel(change, live);
      else {
        change(textTarget(prefix));
        if (prefix === 'edit') { this.styleEditor(); E.ta.focus(); }
        else this.saveState();
      }
      if (!live) renderCtxbar(this);
      return;
    }
    switch (act) {
      case 'preset-color': if (val) { p.color = val; this.savePresets(); } break;
      case 'preset-width': p.width = num(val); this.saveSettings({ presets: this.settings.presets }); renderToolbar(this); return;
      case 'preset-opacity': p.opacity = num(val) / 100; this.saveSettings({ presets: this.settings.presets }); return;
      case 'pressure': p.pressure = !p.pressure; this.savePresets(); break;
      case 'snap': st.snapHighlight = !st.snapHighlight; break;
      case 'autoshape': st.autoShape = !st.autoShape; this.flash(st.autoShape ? 'Formes auto activées' : 'Formes auto désactivées'); break;
      case 'shape-color': if (val) st.shape.color = val; break;
      case 'shape-width': st.shape.width = num(val); this.saveState(); return;
      case 'shape-dash': st.shape.dash = !st.shape.dash; break;
      case 'shape-fill': st.shape.fill = val || null; break;
      case 'shape-fillop': st.shape.fillOpacity = num(val) / 100; this.saveState(); return;
      case 'shape-round': st.shape.radius = st.shape.radius ? 0 : 6; break;
      case 'replace-color': if (val) st.text.replaceColor = val; break;
      case 'eraser-size': this.saveSettings({ eraserSize: num(val) }); return;
      case 'note-color': st.noteColor = val; break;
      case 'mark-color': if (val && st.place) st.place.template.color = val; break;
      case 'sel-color': if (val) this.applySel((a) => { if (a.type === 'text') a.color = val; else if (a.type !== 'image') a.color = val; return a; }); break;
      case 'sel-width': this.applySel((a) => { if ('width' in a) a.width = num(val); return a; }, live); return;
      case 'sel-fill': this.applySel((a) => { if (['rect', 'ellipse', 'polygon'].includes(a.type)) { a.fill = val || null; a.fillOpacity ??= 0.25; } return a; }); break;
      case 'sel-opacity': this.applySel((a) => { a.opacity = num(val) / 100; return a; }, live); return;
      case 'sel-dup': this.duplicateSelection(); break;
      case 'textsel-copy': this.copyTextSel(); return;
      case 'textsel-highlight': this.markupTextSel('highlight'); return;
      case 'textsel-underline': this.markupTextSel('underline'); return;
      case 'textsel-strike': this.markupTextSel('strike'); return;
      case 'selmode-rect': st.selectMode = 'rect'; break;
      case 'scale-open': scaleDialog(this); return;
      case 'mkind-distance': case 'mkind-path': case 'mkind-area':
        if (this.active?.viewer.mpoly) TOOLS.measure.cancelAll(this.active.viewer);
        st.measureKind = act.slice(6); renderToolbar(this); break;
      case 'measure-color': if (val) st.measure = { ...(st.measure || {}), color: val }; break;
      case 'eraser-partial': st.eraserMode = 'partial'; break;
      case 'eraser-object': st.eraserMode = 'object'; break;
      case 'selmode-lasso': st.selectMode = 'lasso'; break;
      case 'sel-front': this.reorderSelection(true); break;
      case 'sel-back': this.reorderSelection(false); break;
      case 'sel-del': this.deleteSelection(); break;
      default: return;
    }
    this.saveState();
    renderCtxbar(this);
  }

  // ---------- menu contextuel sur la page
  onContextMenu(v, e, ctx) {
    if (!ctx) return;
    const page = v.doc.pageById(ctx.pv.id);
    const inside = ctx.x >= 0 && ctx.y >= 0 && ctx.x <= page.w && ctx.y <= page.h;
    const hit = inside && annotAt(v, page, ctx.x, ctx.y);
    const at = { x: e.clientX, y: e.clientY };
    const idx = v.doc.pages.indexOf(page);
    const ts = v.textSelInfo();
    if (ts && ts.page.id === page.id && ts.rects.some(([rx, ry, rw, rh]) => ctx.x >= rx - 2 && ctx.x <= rx + rw + 2 && ctx.y >= ry - 2 && ctx.y <= ry + rh + 2)) {
      menu(at, [
        { label: 'Copier', icon: 'copy', key: 'Ctrl+C', run: () => this.copyTextSel() },
        { label: 'Surligner', icon: 'highlighter', run: () => this.markupTextSel('highlight') },
        { label: 'Souligner', icon: 'text', run: () => this.markupTextSel('underline') },
        { label: 'Barrer', icon: 'minus', run: () => this.markupTextSel('strike') },
      ]);
      return;
    }
    const pageItems = [
      { label: 'Pivoter la page', icon: 'rotR', run: () => v.doc.rotatePage(idx, 90) },
      { label: 'Insérer une page après', icon: 'pageAdd', sub: this.sidebar.blankItems(idx + 1) },
      { label: 'Supprimer la page', icon: 'trash', danger: true, disabled: v.doc.pages.length <= 1, run: () => v.doc.deletePages([idx]) },
    ];
    if (hit) {
      if (!v.selection.ids.has(hit.id)) { this.setTool('select'); v.select(page.id, [hit.id]); }
      menu(at, [
        ...(hit.type === 'text' ? [{ label: 'Modifier le texte', icon: 'text', run: () => this.editText(v, page.id, hit.id) }] : []),
        ...(hit.type === 'note' ? [{ label: 'Ouvrir la note', icon: 'note', run: () => this.openNote(v, page.id, hit.id) }] : []),
        { label: 'Copier', icon: 'copy', key: 'Ctrl+C', run: () => this.copySelection() },
        { label: 'Dupliquer', key: 'Ctrl+D', run: () => this.duplicateSelection() },
        { label: 'Premier plan', icon: 'front', run: () => this.reorderSelection(true) },
        { label: 'Arrière-plan', icon: 'back', run: () => this.reorderSelection(false) },
        '-',
        { label: 'Supprimer', icon: 'trash', key: 'Suppr', danger: true, run: () => this.deleteSelection() },
      ]);
      return;
    }
    const x = Math.max(0, Math.min(page.w - 20, ctx.x)), y = Math.max(0, Math.min(page.h - 20, ctx.y));
    menu(at, [
      { label: 'Coller', icon: 'copy', key: 'Ctrl+V', disabled: !this.clipboard, run: () => this.pasteInternal() },
      { label: 'Ajouter du texte ici', icon: 'text', run: () => {
        const st = this.state.text;
        const a = { id: uid(), type: 'text', x, y: y - st.size * 0.75, w: Math.min(260, page.w - x - 8), h: 0, text: '', size: st.size, color: st.color, font: st.font, bold: st.bold, align: st.align, bg: st.bg };
        v.doc.addAnnot(page, a, 'Texte');
        this.editText(v, page.id, a.id, true);
      } },
      { label: 'Ajouter une note ici', icon: 'note', run: () => {
        const a = { id: uid(), type: 'note', x: x - 4, y: y - 20, text: '', color: this.state.noteColor };
        v.doc.addAnnot(page, a, 'Note');
        this.openNote(v, page.id, a.id, true);
      } },
      '-', ...pageItems,
    ]);
  }

  // ---------- clavier
  bindKeys() {
    const shapeKeys = { r: 'rect', o: 'ellipse', l: 'line', a: 'arrow', g: 'polygon' };
    window.addEventListener('keydown', (e) => {
      const v = this.active?.viewer;
      const typing = e.target.closest?.('input, textarea, select, [contenteditable="true"]');
      const ctrl = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      // raccourcis globaux, même en saisie
      if (ctrl && k === 's') { e.preventDefault(); this.save(this.active, { as: e.shiftKey }); return; }
      if (ctrl && k === 'o') { e.preventDefault(); this.openDialog(); return; }
      if (ctrl && k === 'w') { e.preventDefault(); if (this.active) this.closeTab(this.active); return; }
      if (ctrl && e.key === 'Tab') {
        e.preventDefault();
        if (!this.tabs.length) return;
        const i = this.tabs.indexOf(this.active);
        this.activate(this.tabs[(i + (e.shiftKey ? -1 : 1) + this.tabs.length) % this.tabs.length]);
        return;
      }
      if (ctrl && k === 'f') { e.preventDefault(); if (this.active) this.search.open(); return; }
      if (ctrl && k === 'p') { e.preventDefault(); if (this.active && !modalOpen()) printDialog(this); return; }
      if (typing) return;
      if (modalOpen()) { if (e.key === 'Escape') closeModal(); return; }
      if (ctrl && k === 'b') { e.preventDefault(); this.toggleSidebar(); return; }
      if (!v) return;
      if (ctrl && (k === 'z' || k === 'y')) { e.preventDefault(); if (k === 'y' || e.shiftKey) this.redo(); else this.undo(); return; }
      if (ctrl && (e.key === '=' || e.key === '+')) { e.preventDefault(); v.zoomBy(1.25); return; }
      if (ctrl && e.key === '-') { e.preventDefault(); v.zoomBy(0.8); return; }
      if (ctrl && e.key === '0') { e.preventDefault(); v.animateZoom(96 / 72); return; }
      if (ctrl && e.key === '1') { e.preventDefault(); v.fitWidth(); return; }
      if (ctrl && e.key === '2') { e.preventDefault(); v.fitPage(); return; }
      if (ctrl && k === 'c') { if (this.copyTextSel() || this.copySelection()) e.preventDefault(); return; }
      if (ctrl && k === 'x') { if (this.copySelection(true)) e.preventDefault(); return; }
      if (ctrl && k === 'd') { e.preventDefault(); this.duplicateSelection(); return; }
      if (ctrl && k === 'a') {
        e.preventDefault();
        const page = v.doc.pages[v.currentPage];
        this.setTool('select');
        v.select(page.id, page.annots.map((a) => a.id));
        return;
      }
      if (ctrl) return;
      if (e.key === ' ') {
        e.preventDefault();
        if (!v.spaceDown) { v.spaceDown = true; v.el.classList.add('space-pan'); }
        return;
      }
      if (e.key === 'Escape') {
        if (this.search.isOpen) { this.search.close(); return; }
        if (v.poly) { TOOLS.polygon.cancelAll(v); return; }
        if (v.mpoly) { TOOLS.measure.cancelAll(v); return; }
        if (this.state.tool === 'calibrate') { this.setTool('measure'); return; }
        if (this.state.tool === 'place') { this.setTool('select'); return; }
        if (v.selection.ids.size) { v.clearSelection(); return; }
        if (v.textSel) { v.setTextSel(null); return; }
        return;
      }
      if (e.key === 'Enter' && v.poly) { TOOLS.polygon.finish(v, false); return; }
      if (e.key === 'Enter' && v.mpoly) { TOOLS.measure.finish(v); return; }
      if (e.key === 'Delete' || e.key === 'Backspace') { this.deleteSelection(); return; }
      if (e.key.startsWith('Arrow') && v.selection.ids.size) {
        e.preventDefault();
        const d = e.shiftKey ? 10 : 1;
        this.nudge(e.key === 'ArrowLeft' ? -d : e.key === 'ArrowRight' ? d : 0, e.key === 'ArrowUp' ? -d : e.key === 'ArrowDown' ? d : 0);
        return;
      }
      if (e.key === 'PageDown') { v.scrollToPage(Math.min(v.doc.pages.length - 1, v.currentPage + 1)); return; }
      if (e.key === 'PageUp') { v.scrollToPage(Math.max(0, v.currentPage - 1)); return; }
      if (e.key === ']') { this.reorderSelection(true); return; }
      if (e.key === '[') { this.reorderSelection(false); return; }
      if (e.key === '?') { shortcutsDialog(); return; }
      if (/^[1-9]$/.test(e.key)) {
        const p = this.settings.presets[+e.key - 1];
        if (p) this.setTool('pen', { presetId: p.id });
        return;
      }
      if (e.altKey) return;
      if (k === 'v') this.setTool('select');
      else if (k === 'p') this.setTool('pen', { presetId: this.settings.presets.find((p) => p.id === this.state.lastPen && p.kind === 'pen')?.id || this.settings.presets.find((p) => p.kind === 'pen')?.id || this.settings.presets[0].id });
      else if (k === 'h') {
        const hls = this.settings.presets.filter((p) => p.kind === 'highlighter');
        if (hls.length) {
          const cur = hls.findIndex((p) => p.id === this.state.presetId);
          this.setTool('pen', { presetId: hls[(cur + 1) % hls.length].id });
        }
      } else if (k === 'e') this.setTool('eraser');
      else if (shapeKeys[k]) this.setTool(shapeKeys[k]);
      else if (k === 'm') this.setTool('measure');
      else if (k === 't') this.setTool('text');
      else if (k === 'w') this.setTool('replace');
      else if (k === 'n') this.setTool('note');
      else if (k === 'k') stampsPopover(this, $('#toolbar [data-act="stamps"]'));
      else if (k === 's') signatureDialog(this);
      else if (k === 'i') this.insertImageDialog();
    });
    window.addEventListener('keyup', (e) => {
      if (e.key === ' ') { const v = this.active?.viewer; if (v) { v.spaceDown = false; v.el.classList.remove('space-pan'); } }
    });
    window.addEventListener('blur', () => { const v = this.active?.viewer; if (v) { v.spaceDown = false; v.el.classList.remove('space-pan'); } });
    // collage : image du presse-papiers système, sinon objets copiés dans Stalis
    window.addEventListener('paste', async (e) => {
      if (e.target.closest?.('input, textarea')) return;
      const v = this.active?.viewer;
      if (!v) return;
      const item = [...(e.clipboardData?.items || [])].find((it) => it.type.startsWith('image/'));
      if (item) {
        e.preventDefault();
        const img = await this.loadImage(item.getAsFile());
        const c = this.viewCenter(v);
        this.addAnnotAt(v, c.page, { ...this.imageTemplate(img), id: uid() }, c.x, c.y);
        return;
      }
      if (this.clipboard) { e.preventDefault(); this.pasteInternal(); }
    });
  }

  // ---------- glisser-déposer
  bindDrop() {
    const over = $('#drop-overlay');
    let depth = 0;
    window.addEventListener('dragenter', (e) => {
      if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
      depth++; over.classList.add('show');
    });
    window.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) over.classList.remove('show'); });
    window.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); });
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      depth = 0; over.classList.remove('show');
      const files = [...(e.dataTransfer?.files || [])];
      const v = this.active?.viewer;
      for (const f of files) {
        if (/\.pdf$/i.test(f.name)) {
          const p = api.pathForFile(f);
          if (p) await this.openPath(p); else await this.openBytes(new Uint8Array(await f.arrayBuffer()), f.name);
        } else if (f.type.startsWith('image/') && v) {
          const img = await this.loadImage(f);
          const hit = v.hitPage(e.clientX, e.clientY);
          const c = hit || this.viewCenter(v);
          this.addAnnotAt(v, c.page, { ...this.imageTemplate(img), id: uid() }, c.x, c.y);
        }
      }
    });
  }
}

const app = new App();
window.__stalis = app;
window.__stalisLib = { pdfjsLib, exportDocument, runOcr };
app.init().catch((e) => { console.error(e); document.body.insertAdjacentHTML('beforeend', `<pre style="color:#f88;padding:20px">${esc(e.stack || e)}</pre>`); });
