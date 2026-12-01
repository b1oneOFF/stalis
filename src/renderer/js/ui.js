// Composants d'interface : barre d'outils, barre contextuelle, popovers, menus, panneau latéral, recherche, dialogues.
import { icon } from './icons.js';
import { annotSvg, describe, FONTS, uid, measureFn, inkOutline, outlineToPath } from './annots.js';
import { scaleText } from './measure.js';

export const PALETTE = ['#111318', '#5b6170', '#ffffff', '#e5484d', '#f97316', '#f5b800', '#16a34a', '#0ea5a4', '#2563eb', '#6366f1', '#8b5cf6', '#db2777'];
export const HL_PALETTE = ['#ffe14d', '#ffb340', '#7ee787', '#7cc4ff', '#ff8fc7', '#c4a7ff'];
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export { $, esc };

export function tip(label, key) { return `data-tip="${esc(label)}${key ? `|${key}` : ''}"`; }

// ---------- infobulles
export function initTooltips() {
  const t = document.createElement('div');
  t.className = 'tooltip';
  document.body.appendChild(t);
  let cur = null, timer = 0;
  document.addEventListener('pointerover', (e) => {
    const el = e.target.closest?.('[data-tip]');
    if (el === cur) return;
    cur = el;
    clearTimeout(timer);
    t.classList.remove('show');
    if (!el || e.pointerType === 'touch') return;
    timer = setTimeout(() => {
      const [label, key] = el.dataset.tip.split('|');
      t.innerHTML = `${esc(label)}${key ? `<kbd>${esc(key)}</kbd>` : ''}`;
      const r = el.getBoundingClientRect();
      t.classList.add('show');
      const tw = t.offsetWidth;
      let x = r.left + r.width / 2 - tw / 2;
      x = Math.max(8, Math.min(window.innerWidth - tw - 8, x));
      const below = r.bottom + 8 + 30 < window.innerHeight;
      t.style.left = `${x}px`;
      t.style.top = `${below ? r.bottom + 8 : r.top - 8 - t.offsetHeight}px`;
    }, 450);
  });
  document.addEventListener('pointerdown', () => { clearTimeout(timer); t.classList.remove('show'); cur = null; }, true);
}

// ---------- toasts
export function toast(msg, opts = {}) {
  const host = $('#toasts');
  const el = document.createElement('div');
  el.className = `toast ${opts.kind || ''}`;
  el.innerHTML = `<span>${esc(msg)}</span>${opts.action ? `<button>${esc(opts.action)}</button>` : ''}`;
  if (opts.action) el.querySelector('button').onclick = () => { opts.onAction(); el.remove(); };
  host.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 250); }, opts.ms || 2600);
}

// ---------- popovers et menus
let openPop = null;
export function closePopover() {
  if (openPop) { const p = openPop; openPop = null; p.el.remove(); p.onClose?.(); }
}
export function popover(anchor, html, { onMount, onClose, cls = '', align = 'center', at = null } = {}) {
  closePopover();
  const el = document.createElement('div');
  el.className = `popover ${cls}`;
  el.innerHTML = html;
  document.body.appendChild(el);
  const r = at ? { left: at.x, right: at.x, top: at.y, bottom: at.y, width: 0 } : anchor.getBoundingClientRect();
  const w = el.offsetWidth, h = el.offsetHeight;
  let x = align === 'left' ? r.left : align === 'right' ? r.right - w : r.left + r.width / 2 - w / 2;
  x = Math.max(8, Math.min(window.innerWidth - w - 8, x));
  let y = r.bottom + 8;
  if (y + h > window.innerHeight - 8) y = Math.max(8, r.top - h - 8);
  el.style.left = `${x}px`; el.style.top = `${y}px`;
  openPop = { el, onClose, anchor };
  onMount?.(el);
  return el;
}
document.addEventListener('pointerdown', (e) => {
  if (openPop && !openPop.el.contains(e.target) && !(openPop.anchor && openPop.anchor.contains?.(e.target))) closePopover();
}, true);

export function menu(anchorOrPoint, items) {
  const html = items.map((it, i) => {
    if (it === '-') return '<div class="menu-sep"></div>';
    if (it.header) return `<div class="menu-header">${esc(it.header)}</div>`;
    return `<button class="menu-item${it.danger ? ' danger' : ''}${it.checked ? ' checked' : ''}" data-i="${i}" ${it.disabled ? 'disabled' : ''}>
      <span class="mi-icon">${it.checked !== undefined ? (it.checked ? icon('check', 16) : '') : it.icon ? icon(it.icon, 16) : ''}</span>
      <span class="mi-label">${esc(it.label)}</span>${it.key ? `<kbd>${esc(it.key)}</kbd>` : ''}${it.sub ? icon('chevRight', 14) : ''}</button>`;
  }).join('');
  const isPoint = anchorOrPoint && anchorOrPoint.x !== undefined && !(anchorOrPoint instanceof Element);
  return popover(isPoint ? null : anchorOrPoint, `<div class="menu">${html}</div>`, {
    cls: 'menu-pop', align: isPoint ? 'left' : 'right', at: isPoint ? anchorOrPoint : null,
    onMount: (el) => el.addEventListener('click', (e) => {
      const b = e.target.closest('.menu-item');
      if (!b) return;
      const it = items[+b.dataset.i];
      if (it.sub) { menu(b, it.sub); return; }
      closePopover();
      it.run?.();
    }),
  });
}

// ---------- nuancier
export const SHORT = ['#111318', '#ffffff', '#e5484d', '#f97316', '#f5b800', '#16a34a', '#2563eb', '#8b5cf6'];
export const FULL = ['#111318', '#3a3f4b', '#5b6170', '#9aa1b1', '#ffffff', '#e5484d', '#f97316', '#f5b800', '#16a34a', '#0ea5a4', '#2563eb', '#6366f1', '#8b5cf6', '#db2777', '#7f1d1d', '#92400e',
  '#14532d', '#1e3a8a', '#ffe14d', '#ffb340', '#7ee787', '#7cc4ff', '#ff8fc7', '#c4a7ff'];
export function swatches(current, act, { palette = PALETTE, none = false, custom = true, more = false } = {}) {
  let s = `<div class="swatches">`;
  if (none) s += `<button class="sw none${!current ? ' on' : ''}" data-act="${act}" data-v="" ${tip('Aucun')}></button>`;
  for (const c of palette) s += `<button class="sw${current && current.toLowerCase() === c ? ' on' : ''}" style="--c:${c}" data-act="${act}" data-v="${c}"></button>`;
  const isCustom = current && !palette.includes(current.toLowerCase());
  if (more) {
    s += `<button class="sw custom${isCustom ? ' on' : ''}" data-pick="${act}" data-cur="${current || ''}" ${tip('Plus de couleurs')} style="${isCustom ? `--c:${current}` : ''}"></button>`;
  } else if (custom) {
    s += `<label class="sw custom${isCustom ? ' on' : ''}" ${tip('Couleur personnalisée')} style="${isCustom ? `--c:${current}` : ''}"><input type="color" data-act="${act}" value="${current || '#000000'}"></label>`;
  }
  return s + '</div>';
}
// bouton compact (une pastille) qui ouvre un nuancier
export function colorPick(current, act, { none = false, label = '' } = {}) {
  return `<button class="cpick" data-pick="${act}" data-cur="${current || ''}" data-none="${none ? 1 : ''}" ${tip(label || 'Couleur')}><span class="sw${current ? '' : ' none'}" style="--c:${current || 'transparent'}"></span>${icon('chevDown', 12)}</button>`;
}
export function pickPopover(anchor, onPick) {
  const act = anchor.dataset.pick, cur = anchor.dataset.cur || null, none = !!anchor.dataset.none;
  popover(anchor, `<div class="pick">${swatches(cur, act, { palette: FULL, none, custom: true })}</div>`, {
    cls: 'pick-pop',
    onMount: (el) => {
      el.addEventListener('mousedown', (e) => { if (e.target.type !== 'color') e.preventDefault(); });
      el.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-act]');
        if (b) { onPick(act, b.dataset.v); closePopover(); }
      });
      el.addEventListener('change', (e) => { if (e.target.type === 'color') { onPick(act, e.target.value); closePopover(); } });
    },
  });
}

// ---------- barre d'outils principale
export function renderToolbar(app) {
  const st = app.state;
  const P = app.settings.presets;
  const shapeTools = ['rect', 'ellipse', 'line', 'arrow', 'polygon'];
  const shapeIcon = shapeTools.includes(st.tool) ? st.tool : st.lastShape || 'rect';
  const b = (tool, ic, label, key) => `<button class="tb${st.tool === tool ? ' active' : ''}" data-tool="${tool}" ${tip(label, key)}>${icon(ic)}</button>`;
  const presets = P.map((p, i) => {
    const on = st.tool === 'pen' && st.presetId === p.id;
    return `<button class="preset${on ? ' active' : ''}" data-preset="${p.id}" ${tip(`${p.kind === 'highlighter' ? 'Surligneur' : 'Stylo'} — double-clic pour régler`, i < 9 ? String(i + 1) : '')} style="--c:${p.color}">
      <span class="preset-tip">${icon(p.kind === 'highlighter' ? 'highlighter' : 'pen', 18)}</span>
      <span class="preset-line" style="height:${Math.max(2, Math.min(7, p.width / (p.kind === 'highlighter' ? 3 : 1.2)))}px;opacity:${p.kind === 'highlighter' ? 0.75 : 1}"></span></button>`;
  }).join('');
  const doc = app.active?.doc;
  $('#toolbar').innerHTML = `
    <button class="tb${app.settings.sidebarOpen ? ' on' : ''}" data-act="sidebar" ${tip('Panneau des pages', 'Ctrl+B')}>${icon('sidebar')}</button>
    <span class="sep"></span>
    ${b('select', 'select', 'Sélection', 'V')}${b('hand', 'hand', 'Main (ou Espace)', 'Espace')}
    <span class="sep"></span>
    <div class="presets">${presets}<button class="tb small" data-act="add-preset" ${tip('Nouveau stylo favori')}>${icon('plus', 16)}</button></div>
    <span class="sep"></span>
    ${b('eraser', 'eraser', 'Gomme', 'E')}
    <button class="tb split${shapeTools.includes(st.tool) ? ' active' : ''}" data-act="shapes" data-tool="${shapeIcon}" ${tip('Formes', 'R O L A G')}>${icon(shapeIcon)}<span class="caret">${icon('chevDown', 10)}</span></button>
    <button class="tb split${st.tool === 'measure' || st.tool === 'calibrate' ? ' active' : ''}" data-act="measure" ${tip('Mesures à l’échelle', 'M')}>${icon(st.measureKind === 'area' ? 'area' : st.measureKind === 'path' ? 'path' : 'ruler')}<span class="caret">${icon('chevDown', 10)}</span></button>
    ${b('text', 'text', 'Texte', 'T')}${b('replace', 'replace', 'Remplacer du texte', 'W')}${b('note', 'note', 'Note', 'N')}
    <span class="sep"></span>
    <button class="tb${st.tool === 'place' && st.place?.group === 'stamp' ? ' active' : ''}" data-act="stamps" ${tip('Coches et tampons', 'K')}>${icon('stamp')}</button>
    <button class="tb${st.tool === 'place' && st.place?.group === 'sign' ? ' active' : ''}" data-act="sign" ${tip('Signature', 'S')}>${icon('sign')}</button>
    <button class="tb" data-act="image" ${tip('Image', 'I')}>${icon('image')}</button>
    <span class="sep"></span>
    <button class="tb" data-act="undo" ${tip('Annuler', 'Ctrl+Z')} ${doc?.undoStack.length ? '' : 'disabled'}>${icon('undo')}</button>
    <button class="tb" data-act="redo" ${tip('Rétablir', 'Ctrl+Y')} ${doc?.redoStack.length ? '' : 'disabled'}>${icon('redo')}</button>
    <span class="sep"></span>
    <button class="tb" data-act="search" ${tip('Rechercher', 'Ctrl+F')}>${icon('search')}</button>
    <button class="tb" data-act="menu" ${tip('Menu')}>${icon('menu')}</button>`;
}

// ---------- barre contextuelle
const range = (act, val, min, max, step, label, unit = '') => {
  val = Math.round(val * 10) / 10;
  return `<label class="rng">${label ? `<span>${label}</span>` : ''}<input type="range" data-act="${act}" min="${min}" max="${max}" step="${step}" value="${val}"><output>${val}${unit}</output></label>`;
};
const toggle = (act, on, ic, label) => `<button class="tg${on ? ' on' : ''}" data-act="${act}" ${tip(label)}>${icon(ic, 16)}</button>`;
const sep = '<span class="sep"></span>';

export function renderCtxbar(app) {
  const st = app.state;
  const v = app.active?.viewer;
  const sel = v ? v.selectedAnnots() : [];
  let h = '';
  if (app.editing) {
    h = textControls(app, app.editing.annot, 'edit');
  } else if (st.tool === 'select' && sel.length) {
    h = selectionControls(app, sel);
  } else if (st.tool === 'select' && v?.textSelInfo()) {
    const n = v.textSelInfo().text.length;
    h = `<span class="lbl">${n} caractère${n > 1 ? 's' : ''}</span>${sep}
      <button class="btn small ghost" data-act="textsel-copy">${icon('copy', 15)} Copier</button>
      <button class="btn small ghost" data-act="textsel-highlight"><span class="mk hl"></span>Surligner</button>
      <button class="btn small ghost" data-act="textsel-underline"><span class="mk ul"></span>Souligner</button>
      <button class="btn small ghost" data-act="textsel-strike"><span class="mk st"></span>Barrer</button>`;
  } else if (st.tool === 'pen') {
    const p = app.currentPreset();
    const hl = p.kind === 'highlighter';
    h = `${swatches(p.color, 'preset-color', { palette: hl ? HL_PALETTE : SHORT, more: true })}${sep}
      ${range('preset-width', p.width, hl ? 4 : 0.5, hl ? 30 : 16, hl ? 1 : 0.5, 'Épaisseur')}
      ${hl ? range('preset-opacity', Math.round(p.opacity * 100), 15, 80, 5, 'Opacité', '%') : range('preset-opacity', Math.round(p.opacity * 100), 10, 100, 5, 'Opacité', '%')}
      ${sep}${hl ? toggle('snap', st.snapHighlight, 'magnet', 'Aligner sur le texte') : toggle('pressure', p.pressure, 'pressure', 'Épaisseur variable (pression / vitesse)')}
      ${toggle('autoshape', st.autoShape, 'magic', 'Formes auto : maintiens le trait immobile pour obtenir une forme parfaite')}`;
  } else if (['rect', 'ellipse', 'line', 'arrow', 'polygon'].includes(st.tool)) {
    const s = st.shape;
    const fillable = ['rect', 'ellipse', 'polygon'].includes(st.tool);
    h = `<span class="lbl">Contour</span>${swatches(s.color, 'shape-color', { palette: SHORT, more: true })}${sep}${range('shape-width', s.width, 0.5, 14, 0.5, '')}${toggle('shape-dash', s.dash, 'dash', 'Pointillés')}
      ${fillable ? `${sep}<span class="lbl">Fond</span>${colorPick(s.fill, 'shape-fill', { none: true, label: 'Couleur du fond' })}${s.fill ? range('shape-fillop', Math.round(s.fillOpacity * 100), 5, 100, 5, '', '%') : ''}` : ''}
      ${st.tool === 'rect' ? toggle('shape-round', !!s.radius, 'rect', 'Coins arrondis') : ''}
      ${st.tool === 'polygon' ? `<span class="hint">Clique pour chaque sommet · double-clic ou Entrée pour finir</span>` : ''}`;
  } else if (st.tool === 'measure' && v) {
    const page = v.doc.pages[v.currentPage];
    const k = st.measureKind || 'distance';
    const ms = st.measure || {};
    h = `<button class="btn small ghost" data-act="scale-open" ${tip('Changer l’échelle de la page')}>${icon('scale', 15)} ${scaleText(page?.scale)}</button>${sep}
      <div class="seg mini"><button data-act="mkind-distance" class="${k === 'distance' ? 'on' : ''}">Distance</button><button data-act="mkind-path" class="${k === 'path' ? 'on' : ''}">Longueur</button><button data-act="mkind-area" class="${k === 'area' ? 'on' : ''}">Surface</button></div>${sep}
      ${swatches(ms.color || '#e5484d', 'measure-color', { palette: SHORT, more: true })}
      <span class="hint">${k === 'distance' ? 'Glisse d’un point à l’autre' : 'Clique chaque point · double-clic ou Entrée pour finir'} · Maj = angles droits</span>`;
  } else if (st.tool === 'calibrate') {
    h = `<span class="hint">${icon('ruler', 16)} Trace une ligne sur une cote connue du plan (Maj pour l’aligner), puis indique sa vraie longueur.</span>`;
  } else if (st.tool === 'text') {
    h = textControls(app, st.text, 'text');
  } else if (st.tool === 'replace') {
    h = `<span class="hint">${icon('replace', 16)} Clique sur une ligne de texte, ou encadre une zone : le texte est masqué et réécrit, prêt à modifier.</span>${sep}<span class="lbl">Couleur</span>${swatches(st.text.replaceColor || '#111318', 'replace-color', { palette: SHORT, more: true })}`;
  } else if (st.tool === 'eraser') {
    const obj = st.eraserMode === 'object';
    h = `<div class="seg mini"><button data-act="eraser-partial" class="${obj ? '' : 'on'}">Partielle</button><button data-act="eraser-object" class="${obj ? 'on' : ''}">Objet entier</button></div>${sep}${range('eraser-size', app.settings.eraserSize || 12, 4, 40, 1, 'Taille')}<span class="hint">${obj ? 'Efface chaque objet touché' : 'Efface seulement la partie des traits touchée'} · bouton gomme du stylet aussi</span>`;
  } else if (st.tool === 'note') {
    h = `<span class="lbl">Couleur</span>${swatches(st.noteColor, 'note-color', { palette: ['#ffd54a', '#7ee787', '#7cc4ff', '#ff8fc7', '#c4a7ff', '#ffb340'], custom: false })}<span class="hint">Clique sur la page pour coller une note</span>`;
  } else if (st.tool === 'place') {
    h = `<span class="hint">Clique sur la page pour placer${st.place?.sticky ? ' (autant de fois que tu veux)' : ''} · Échap pour arrêter</span>`;
    if (st.place?.markKind) h = `<span class="lbl">Couleur</span>${swatches(st.place.template.color, 'mark-color', { palette: SHORT, more: true })}${sep}` + h;
  } else if (st.tool === 'hand') {
    h = `<span class="hint">Glisse pour te déplacer · pince ou Ctrl + molette pour zoomer</span>`;
  } else if (st.tool === 'select') {
    const lasso = st.selectMode === 'lasso';
    h = `${toggle('selmode-rect', !lasso, 'marquee', 'Sélection rectangulaire')}${toggle('selmode-lasso', lasso, 'lasso', 'Lasso : entoure les objets à main levée')}${sep}
      <span class="hint">Clique un objet pour le modifier · glisse sur le texte pour le copier · Alt + glisser pour dupliquer</span>`;
  }
  const bar = $('#ctxbar');
  bar.innerHTML = h;
  bar.classList.toggle('empty', !h);
}

function textControls(app, t, prefix) {
  return `<select data-act="${prefix}-font" class="sel">${Object.entries(FONTS).map(([k, f]) => `<option value="${k}" ${t.font === k ? 'selected' : ''}>${f.label}</option>`).join('')}</select>
    <div class="num"><button data-act="${prefix}-size" data-v="-1">${icon('minus', 14)}</button><input data-act="${prefix}-size-in" value="${t.size}" inputmode="decimal"><button data-act="${prefix}-size" data-v="1">${icon('plus', 14)}</button></div>
    ${toggle(`${prefix}-bold`, t.bold, 'bold', 'Gras')}
    ${toggle(`${prefix}-align-left`, !t.align || t.align === 'left', 'alignL', 'Aligner à gauche')}${toggle(`${prefix}-align-center`, t.align === 'center', 'alignC', 'Centrer')}${toggle(`${prefix}-align-right`, t.align === 'right', 'alignR', 'Aligner à droite')}
    ${sep}${swatches(t.color, `${prefix}-color`, { palette: SHORT, more: true })}
    <span class="lbl">Fond</span>${colorPick(t.bg, `${prefix}-bg`, { none: true, label: 'Fond du texte' })}`;
}
function selectionControls(app, sel) {
  const one = sel.length === 1 ? sel[0] : null;
  let h = `<span class="lbl">${sel.length > 1 ? `${sel.length} objets` : describe(one).name}</span>${sep}`;
  if (one && one.type === 'text') {
    h += textControls(app, one, 'sel-text');
  } else if (!(one && one.type === 'image')) {
    const color = sel[0].color;
    const isHl = sel.every((a) => a.type === 'highlight' || a.highlighter);
    h += swatches(color, 'sel-color', { palette: isHl ? HL_PALETTE : SHORT, more: true });
    const widthable = sel.filter((a) => ['ink', 'rect', 'ellipse', 'line', 'arrow', 'polygon', 'mark', 'sign', 'measure'].includes(a.type));
    if (widthable.length) h += sep + range('sel-width', widthable[0].width, 0.5, isHl ? 30 : 16, 0.5, 'Épaisseur');
    const fillable = sel.filter((a) => ['rect', 'ellipse', 'polygon'].includes(a.type));
    if (fillable.length) h += `${sep}<span class="lbl">Fond</span>${colorPick(fillable[0].fill, 'sel-fill', { none: true, label: 'Couleur du fond' })}`;
    if (sel.some((a) => a.opacity !== undefined && a.type !== 'text')) h += range('sel-opacity', Math.round((sel[0].opacity ?? 1) * 100), 10, 100, 5, 'Opacité', '%');
  }
  h += `${sep}<button class="tg" data-act="sel-dup" ${tip('Dupliquer', 'Ctrl+D')}>${icon('copy', 16)}</button>
    <button class="tg" data-act="sel-front" ${tip('Premier plan', ']')}>${icon('front', 16)}</button>
    <button class="tg" data-act="sel-back" ${tip('Arrière-plan', '[')}>${icon('back', 16)}</button>
    <button class="tg danger" data-act="sel-del" ${tip('Supprimer', 'Suppr')}>${icon('trash', 16)}</button>`;
  return h;
}

// ---------- éditeur de stylo favori
export function presetEditor(app, anchor, preset) {
  const render = () => {
    const p = app.settings.presets.find((x) => x.id === preset.id);
    if (!p) return '';
    const hl = p.kind === 'highlighter';
    const kinds = `<div class="seg"><button data-k="pen" class="${!hl ? 'on' : ''}">${icon('pen', 15)} Stylo</button><button data-k="highlighter" class="${hl ? 'on' : ''}">${icon('highlighter', 15)} Surligneur</button></div>`;
    const demo = { type: 'ink', color: p.color, width: p.width, opacity: p.opacity, pressure: p.pressure && !hl, highlighter: hl, sim: true, points: Array.from({ length: 40 }, (_, i) => [14 + i * 5.2, 26 + Math.sin(i / 5) * 10, 0.3 + 0.5 * Math.sin(i / 12)]) };
    return `<div class="pe">
      <div class="pe-demo"><svg viewBox="0 0 230 52"><path d="${outlineToPath(inkOutline(demo.points, demo))}" fill="${p.color}" fill-opacity="${p.opacity}" style="${hl ? 'mix-blend-mode:multiply' : ''}"/></svg></div>
      ${kinds}
      <div class="pe-row">${swatches(p.color, 'pe-color', { palette: hl ? HL_PALETTE.concat(PALETTE.slice(3, 9)) : PALETTE })}</div>
      <div class="pe-row">${range('pe-width', p.width, hl ? 4 : 0.5, hl ? 30 : 16, hl ? 1 : 0.5, 'Épaisseur')}</div>
      <div class="pe-row">${range('pe-opacity', Math.round(p.opacity * 100), 10, 100, 5, 'Opacité', '%')}</div>
      ${hl ? '' : `<label class="pe-check"><input type="checkbox" data-act="pe-pressure" ${p.pressure ? 'checked' : ''}> Épaisseur variable (pression du stylet / vitesse)</label>`}
      <div class="pe-actions"><button class="btn ghost danger" data-act="pe-delete" ${app.settings.presets.length <= 1 ? 'disabled' : ''}>${icon('trash', 15)} Supprimer</button><button class="btn" data-act="pe-done">OK</button></div>
    </div>`;
  };
  const pop = popover(anchor, render(), {
    cls: 'pe-pop',
    onMount: (el) => {
      const upd = (patch) => {
        Object.assign(app.settings.presets.find((x) => x.id === preset.id), patch);
        app.savePresets();
        const scroll = el.scrollTop;
        el.innerHTML = render();
        el.scrollTop = scroll;
      };
      el.addEventListener('click', (e) => {
        const k = e.target.closest('[data-k]');
        if (k) {
          const hl = k.dataset.k === 'highlighter';
          upd({ kind: k.dataset.k, width: hl ? 14 : 2, opacity: hl ? 0.4 : 1, color: hl ? HL_PALETTE[0] : '#111318' });
          return;
        }
        const t = e.target.closest('[data-act]');
        if (!t) return;
        if (t.dataset.act === 'pe-color' && t.dataset.v) upd({ color: t.dataset.v });
        if (t.dataset.act === 'pe-delete') { app.deletePreset(preset.id); closePopover(); }
        if (t.dataset.act === 'pe-done') closePopover();
      });
      el.addEventListener('input', (e) => {
        const t = e.target;
        const o = t.parentElement.querySelector('output');
        if (t.dataset.act === 'pe-width') { if (o) o.textContent = t.value; upd({ width: +t.value }); }
        if (t.dataset.act === 'pe-opacity') { if (o) o.textContent = `${t.value}%`; upd({ opacity: +t.value / 100 }); }
        if (t.dataset.act === 'pe-color' && t.type === 'color') upd({ color: t.value });
        if (t.dataset.act === 'pe-pressure') upd({ pressure: t.checked });
      });
    },
  });
  return pop;
}

// ---------- tampons
export function stampsPopover(app, anchor) {
  const today = new Date().toLocaleDateString('fr-FR');
  const stamps = [
    { t: 'APPROUVÉ', c: '#16a34a' }, { t: 'REFUSÉ', c: '#e5484d' }, { t: 'VU', c: '#2563eb' }, { t: 'À REVOIR', c: '#f97316' },
    { t: 'CONFIDENTIEL', c: '#e5484d' }, { t: 'BROUILLON', c: '#5b6170' }, { t: 'PAYÉ', c: '#16a34a' }, { t: today, c: '#2563eb' },
  ];
  const marks = [{ k: 'check', c: '#16a34a', l: 'Coche' }, { k: 'cross', c: '#e5484d', l: 'Croix' }, { k: 'dot', c: '#111318', l: 'Point' }];
  const html = `<div class="stamps">
    <div class="st-title">Coches <span>· clique autant de fois que tu veux</span></div>
    <div class="st-marks">${marks.map((m) => `<button data-mark="${m.k}" data-c="${m.c}" ${tip(m.l)}><svg viewBox="0 0 24 24" width="26" height="26">${annotSvg({ id: 'x', type: 'mark', kind: m.k, x: 3, y: 3, w: 18, h: 18, color: m.c, width: 2.6 })}</svg></button>`).join('')}</div>
    <div class="st-title">Tampons</div>
    <div class="st-grid">${stamps.map((s) => `<button data-stamp="${esc(s.t)}" data-c="${s.c}" style="--c:${s.c}">${esc(s.t)}</button>`).join('')}</div>
    <div class="st-custom"><input placeholder="Tampon personnalisé…" maxlength="40"><button class="btn small">Placer</button></div>
  </div>`;
  popover(anchor, html, {
    cls: 'stamps-pop',
    onMount: (el) => {
      const placeStamp = (text, color) => {
        const a = { type: 'text', text, size: 15, bold: true, color, font: 'sans', align: 'center', border: true, bg: null };
        const m = measureFn(a);
        a.w = Math.ceil(m(text) + 22);
        a.h = 0;
        app.startPlace({ group: 'stamp', sticky: false, template: a });
        closePopover();
      };
      el.addEventListener('click', (e) => {
        const mk = e.target.closest('[data-mark]');
        if (mk) {
          app.startPlace({ group: 'stamp', sticky: true, markKind: mk.dataset.mark, template: { type: 'mark', kind: mk.dataset.mark, w: 14, h: 14, color: mk.dataset.c, width: 2 } });
          closePopover();
        }
        const s = e.target.closest('[data-stamp]');
        if (s) placeStamp(s.dataset.stamp, s.dataset.c);
        if (e.target.closest('.st-custom button')) {
          const v = el.querySelector('.st-custom input').value.trim();
          if (v) placeStamp(v.toUpperCase(), '#2563eb');
        }
      });
      el.querySelector('.st-custom input').addEventListener('keydown', (e) => { if (e.key === 'Enter') el.querySelector('.st-custom button').click(); });
    },
  });
}

// ---------- signatures
export function signatureDialog(app) {
  const sigs = app.settings.signatures || [];
  const preview = (s) => {
    const a = { id: 'p', type: 'sign', x: 4, y: 4, w: 152, h: 152 / s.ratio, strokes: s.strokes, color: s.color, width: s.width * (152 / 400) };
    const hgt = Math.min(56, a.h + 8);
    return `<svg viewBox="0 0 160 ${a.h + 8}" height="${hgt}">${annotSvg(a)}</svg>`;
  };
  const dlg = modal(`
    <h2>${icon('sign', 20)} Signatures</h2>
    ${sigs.length ? `<div class="sig-list">${sigs.map((s) => `<div class="sig" data-id="${s.id}"><button class="sig-use">${preview(s)}</button><button class="sig-del" ${tip('Supprimer')}>${icon('trash', 15)}</button></div>`).join('')}</div><div class="sig-or">ou dessine-en une nouvelle</div>` : '<p class="muted">Dessine ta signature avec le trackpad, la souris ou un stylet. Elle sera enregistrée pour la prochaine fois.</p>'}
    <div class="sig-pad"><canvas></canvas><div class="sig-line"></div><span class="sig-hint">Signe ici</span></div>
    <div class="sig-tools">${swatches('#1a1f36', 'sig-color', { palette: ['#1a1f36', '#2563eb', '#111318', '#e5484d'], custom: false })}<span class="grow"></span><button class="btn ghost" data-act="clear">Effacer</button><button class="btn" data-act="save" disabled>Enregistrer et placer</button></div>`, 'sig-modal');
  const canvas = dlg.querySelector('canvas');
  const pad = dlg.querySelector('.sig-pad');
  const W = 400, H = 150;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = W * 2 * dpr; canvas.height = H * 2 * dpr;
  canvas.style.width = '100%';
  const ctx = canvas.getContext('2d');
  ctx.scale(2 * dpr, 2 * dpr);
  let strokes = [], cur = null, color = '#1a1f36';
  const redraw = () => {
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = color;
    for (const s of strokes.concat(cur ? [cur] : [])) {
      const path = new Path2D(outlineToPath(inkOutline(s, { width: 3.2, pressure: true, sim: s.sim })));
      ctx.fill(path);
    }
    dlg.querySelector('[data-act="save"]').disabled = !strokes.length;
    pad.classList.toggle('has', strokes.length > 0 || !!cur);
  };
  const pos = (e) => { const r = canvas.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H, e.pointerType === 'pen' ? e.pressure : 0.5]; };
  canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); cur = [pos(e)]; cur.sim = e.pointerType !== 'pen'; redraw(); });
  canvas.addEventListener('pointermove', (e) => { if (!cur) return; for (const ev of e.getCoalescedEvents?.() || [e]) cur.push(pos(ev)); redraw(); });
  canvas.addEventListener('pointerup', () => { if (cur && cur.length) { const s = cur.map((p) => p); s.sim = cur.sim; strokes.push(s); } cur = null; redraw(); });
  dlg.addEventListener('click', (e) => {
    const t = e.target.closest('[data-act]');
    if (t?.dataset.act === 'clear') { strokes = []; redraw(); }
    if (t?.dataset.act === 'sig-color' && t.dataset.v) { color = t.dataset.v; dlg.querySelectorAll('.sw').forEach((b) => b.classList.toggle('on', b.dataset.v === color)); redraw(); }
    if (t?.dataset.act === 'save') {
      // normalise dans la boîte englobante
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const s of strokes) for (const p of s) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
      const m = 3; x0 -= m; y0 -= m; x1 += m; y1 += m;
      const w = x1 - x0, h = y1 - y0;
      const sig = { id: uid('sig'), ratio: w / h, color, width: 3.2 * (400 / w), strokes: strokes.map((s) => s.map((p) => [+((p[0] - x0) / w).toFixed(4), +((p[1] - y0) / h).toFixed(4), +p[2].toFixed(2)])) };
      app.settings.signatures = [...(app.settings.signatures || []), sig];
      app.saveSettings({ signatures: app.settings.signatures });
      closeModal();
      app.placeSignature(sig);
    }
    const sg = e.target.closest('.sig');
    if (sg && e.target.closest('.sig-use')) { closeModal(); app.placeSignature(sigs.find((s) => s.id === sg.dataset.id)); }
    if (sg && e.target.closest('.sig-del')) {
      app.settings.signatures = sigs.filter((s) => s.id !== sg.dataset.id);
      app.saveSettings({ signatures: app.settings.signatures });
      closeModal(); signatureDialog(app);
    }
  });
}

// ---------- modale générique
export function modal(html, cls = '') {
  closeModal();
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal ${cls}"><button class="modal-x">${icon('close', 18)}</button>${html}</div>`;
  document.body.appendChild(back);
  back.addEventListener('pointerdown', (e) => { if (e.target === back) closeModal(); });
  back.querySelector('.modal-x').onclick = closeModal;
  requestAnimationFrame(() => back.classList.add('show'));
  return back.querySelector('.modal');
}
export function closeModal() { document.querySelectorAll('.modal-back').forEach((m) => m.remove()); }
export const modalOpen = () => !!document.querySelector('.modal-back');

export function shortcutsDialog() {
  const rows = [
    ['Outils', [['V', 'Sélection'], ['Espace (maintenu)', 'Main / se déplacer'], ['1 … 9', 'Stylos favoris'], ['P', 'Dernier stylo'], ['H', 'Surligneur'], ['E', 'Gomme'], ['R · O · L · A · G', 'Rectangle · Ellipse · Ligne · Flèche · Polygone'], ['T', 'Texte'], ['W', 'Remplacer du texte'], ['N', 'Note'], ['K', 'Coches et tampons'], ['S', 'Signature'], ['I', 'Image']]],
    ['Trackpad et écran', [['Glisser à 2 doigts', 'Se déplacer'], ['Pincer', 'Zoomer'], ['Clic maintenu + glisser', 'Dessiner'], ['Trait maintenu immobile', 'Forme parfaite'], ['Stylet', 'Pression + gomme au bouton'], ['Doigt (écran tactile)', 'Se déplacer / pincer']]],
    ['Édition', [['Ctrl+Z / Ctrl+Y', 'Annuler / rétablir'], ['Ctrl+C / Ctrl+V', 'Copier / coller (images aussi)'], ['Ctrl+D', 'Dupliquer'], ['Alt + glisser', 'Dupliquer en déplaçant'], ['Suppr', 'Supprimer'], ['Flèches', 'Décaler (Maj = ×10)'], ['Maj', 'Formes carrées / angles droits']]],
    ['Document', [['Ctrl+O', 'Ouvrir'], ['Ctrl+S', 'Enregistrer'], ['Ctrl+Maj+S', 'Enregistrer sous'], ['Ctrl+F', 'Rechercher'], ['Ctrl+W', 'Fermer l’onglet'], ['Ctrl+Tab', 'Onglet suivant'], ['Ctrl + / − / 0', 'Zoom · 100 %'], ['Ctrl+1 / Ctrl+2', 'Pleine largeur / page entière'], ['Ctrl+B', 'Panneau des pages']]],
  ];
  modal(`<h2>${icon('keyboard', 20)} Raccourcis</h2><div class="keys">${rows.map(([t, list]) => `<div><h3>${t}</h3>${list.map(([k, d]) => `<div class="krow"><kbd>${esc(k)}</kbd><span>${esc(d)}</span></div>`).join('')}</div>`).join('')}</div>`, 'keys-modal');
}
