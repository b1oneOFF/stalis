// Outils d'édition. Chaque outil reçoit (viewer, ctx) ; ctx contient pv, page, x, y (coords page).
import { uid, annotSvg, inkOutline, outlineToPath, hitTest, translated, resized, bbox, intersectsRect, isHighlightLayer } from './annots.js';
import { recognize } from './recognize.js';
import { subRect } from './pdfio.js';
import { posAt, wordAt, lineAt, isEmpty } from './textsel.js';
import { DEFAULT_SCALE, polyLength } from './measure.js';

const HOLD_MS = 520;
const live = (v, pv) => v.overlay(pv);
const pageOf = (v, ctx) => v.doc.pageById(ctx.pv.id);

// ---------- recherche de l'annotation sous le pointeur (le dessus d'abord, surlignages en dernier)
export function annotAt(v, page, x, y) {
  const tol = 5 / v.s;
  const list = page.annots;
  for (let i = list.length - 1; i >= 0; i--) if (!isHighlightLayer(list[i]) && hitTest(list[i], x, y, tol)) return list[i];
  for (let i = list.length - 1; i >= 0; i--) if (isHighlightLayer(list[i]) && hitTest(list[i], x, y, tol)) return list[i];
  return null;
}

// ---------- stylo / surligneur (avec reconnaissance de formes au maintien)
const pen = {
  down(v, ctx) {
    const pr = v.app.currentPreset();
    ctx.pts = [[ctx.x, ctx.y, ctx.pressure]];
    ctx.a = { id: uid(), type: 'ink', color: pr.color, width: pr.width, opacity: pr.opacity, pressure: pr.kind === 'pen' && pr.pressure, highlighter: pr.kind === 'highlighter', sim: ctx.pointerType !== 'pen' };
    const host = ctx.a.highlighter ? ctx.pv.hl : live(v, ctx.pv);
    ctx.path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    ctx.path.setAttribute('fill', pr.color);
    ctx.path.setAttribute('fill-opacity', pr.opacity);
    ctx.path.classList.add('live-ink');
    host.appendChild(ctx.path);
    ctx.anchor = [ctx.e.clientX, ctx.e.clientY];
    this.armHold(v, ctx);
    this.draw(ctx);
  },
  armHold(v, ctx) {
    clearTimeout(ctx.hold);
    if (!v.app.state.autoShape) return;
    ctx.hold = setTimeout(() => {
      if (ctx.shape || ctx.pts.length < 6) return;
      const shape = recognize(ctx.pts);
      if (!shape) return;
      if (ctx.a.highlighter && shape.type !== 'line') return;
      ctx.shape = shape;
      ctx.path.remove();
      v.app.flash?.('Forme détectée');
      this.drawShape(v, ctx);
    }, HOLD_MS);
  },
  draw(ctx) {
    if (ctx.raf) return;
    ctx.raf = requestAnimationFrame(() => {
      ctx.raf = 0;
      const pts = inkOutline(ctx.pts, { ...ctx.a });
      ctx.path.setAttribute('d', outlineToPath(pts));
    });
  },
  shapeAnnot(ctx) {
    const s = ctx.shape, a = ctx.a;
    if (a.highlighter) return { ...a, points: [[s.x1, s.y1, 0.5], [s.x2, s.y2, 0.5]] };
    const base = { id: a.id, color: a.color, width: Math.max(1, a.width * 0.85), opacity: a.opacity };
    if (s.type === 'line') return { ...base, type: 'line', x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2 };
    if (s.type === 'polygon') return { ...base, type: 'polygon', points: s.points, closed: s.closed, fill: null };
    return { ...base, type: s.type, x: s.x, y: s.y, w: s.w, h: s.h, fill: null };
  },
  drawShape(v, ctx) {
    const g = live(v, ctx.pv);
    g.innerHTML = annotSvg(this.shapeAnnot(ctx));
  },
  move(v, ctx, m) {
    if (ctx.shape) {
      if (ctx.shape.type === 'line') { ctx.shape.x2 = m.x; ctx.shape.y2 = m.y; this.drawShape(v, ctx); }
      return;
    }
    const last = ctx.pts[ctx.pts.length - 1];
    if (Math.hypot(m.x - last[0], m.y - last[1]) < 0.35 / v.s) return;
    ctx.pts.push([m.x, m.y, m.pressure]);
    if (Math.hypot(m.e.clientX - ctx.anchor[0], m.e.clientY - ctx.anchor[1]) > 3) {
      ctx.anchor = [m.e.clientX, m.e.clientY];
      this.armHold(v, ctx);
    }
    this.draw(ctx);
  },
  async up(v, ctx) {
    clearTimeout(ctx.hold);
    cancelAnimationFrame(ctx.raf);
    const page = pageOf(v, ctx);
    let a;
    if (ctx.shape) a = this.shapeAnnot(ctx);
    else a = { ...ctx.a, points: ctx.pts };
    if (a.highlighter && v.app.state.snapHighlight) {
      const hl = await snapHighlight(v, page, a.type === 'ink' ? a.points : [[a.x1, a.y1], [a.x2, a.y2]], a);
      if (hl) a = hl;
    }
    ctx.path.remove();
    v.clearOverlays();
    v.doc.addAnnot(page, a, a.highlighter ? 'Surlignage' : 'Trait');
  },
  cancel(v, ctx) { clearTimeout(ctx.hold); ctx.path?.remove(); v.clearOverlays(); },
};

// index du caractère sous une abscisse (largeurs de glyphes mesurées)
export function charAt(it, x, ceil) {
  const L = it.str.length;
  if (x <= it.x) return 0;
  if (x >= it.x + it.w) return L;
  for (let i = 1; i <= L; i++) {
    const r = subRect(it, 0, i);
    const end = r[0] + r[2];
    if (end >= x) {
      const start = subRect(it, 0, i - 1);
      const mid = (start[0] + start[2] + end) / 2;
      return ceil ? (x > start[0] + start[2] ? i : i - 1) : (x < mid ? i - 1 : i);
    }
  }
  return L;
}

// surligneur aimanté : transforme un trait horizontal sur du texte en vrai surlignage PDF
async function snapHighlight(v, page, pts, a) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
  if (x1 - x0 < 6) return null;
  const items = await v.doc.textItems(page);
  const cy = (y0 + y1) / 2;
  const rects = [];
  for (const it of items) {
    if (!it.horiz || !it.str.trim()) continue;
    const midY = it.y + it.h / 2;
    const tolY = Math.max(it.h * 0.55, a.width * 0.5);
    if (Math.abs(midY - cy) > tolY && !(midY >= y0 && midY <= y1 && y1 - y0 < it.h * 2.2)) continue;
    if (it.x + it.w < x0 || it.x > x1) continue;
    const L = it.str.length;
    let i0 = charAt(it, x0, false), i1 = charAt(it, x1, true);
    if (it.dir < 0) [i0, i1] = [L - i1, L - i0];
    i0 = Math.max(0, i0); i1 = Math.min(L, i1);
    // on arrondit aux mots entiers si le trait les couvre presque
    while (i0 > 0 && /\S/.test(it.str[i0 - 1]) && /\S/.test(it.str[i0])) i0--;
    while (i1 < L && /\S/.test(it.str[i1]) && /\S/.test(it.str[i1 - 1])) i1++;
    if (i1 <= i0) continue;
    rects.push(subRect(it, i0, i1));
  }
  if (!rects.length) return null;
  // une seule ligne visée : on garde les rectangles sur la ligne la plus proche
  const lines = [];
  for (const r of rects.sort((p, q) => p[1] - q[1])) {
    const ln = lines.find((l) => Math.abs(l[0][1] + l[0][3] / 2 - (r[1] + r[3] / 2)) < r[3] * 0.5);
    if (ln) ln.push(r); else lines.push([r]);
  }
  const merged = lines.map((ln) => {
    const xa = Math.min(...ln.map((r) => r[0])), xb = Math.max(...ln.map((r) => r[0] + r[2]));
    const ya = Math.min(...ln.map((r) => r[1])), yb = Math.max(...ln.map((r) => r[1] + r[3]));
    return [xa, ya, xb - xa, yb - ya];
  });
  return { id: a.id, type: 'highlight', color: a.color, opacity: Math.min(0.55, a.opacity), rects: merged };
}

// découpe un trait autour du point (x, y) : renvoie les morceaux restants
export function splitInk(a, x, y, r) {
  const step = Math.max(0.4, a.width * 0.35);
  const dense = [];
  const P = a.points;
  for (let i = 0; i < P.length; i++) {
    if (i) {
      const [x0, y0, p0] = P[i - 1], [x1, y1, p1] = P[i];
      const n = Math.floor(Math.hypot(x1 - x0, y1 - y0) / step);
      for (let k = 1; k < n; k++) { const t = k / n; dense.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, (p0 ?? 0.5) + ((p1 ?? 0.5) - (p0 ?? 0.5)) * t]); }
    }
    dense.push(P[i]);
  }
  const lim = r + a.width / 2;
  const runs = [];
  let cur = [];
  for (const p of dense) {
    if (Math.hypot(p[0] - x, p[1] - y) <= lim) { if (cur.length) runs.push(cur); cur = []; } else cur.push(p);
  }
  if (cur.length) runs.push(cur);
  return runs.filter((run) => run.length >= 2 || (run.length === 1 && P.length === 1)).map((run, k) => ({ ...a, id: k ? uid() : a.id, points: run }));
}

// ---------- gomme (partielle ou par objet)
const eraser = {
  radius: (v) => (v.app.settings.eraserSize || 12) / v.s,
  down(v, ctx) {
    v.doc.begin('Gomme');
    ctx.erased = 0;
    ctx.last = [ctx.x, ctx.y];
    this.eraseAt(v, ctx, ctx.x, ctx.y);
    this.cursor(v, ctx.pv, ctx.x, ctx.y);
  },
  eraseAt(v, ctx, x, y) {
    const page = pageOf(v, ctx);
    const r = this.radius(v);
    const partial = v.app.state.eraserMode !== 'object';
    const hits = page.annots.filter((a) => hitTest(a, x, y, r));
    if (!hits.length) return;
    const arr = v.doc.annotsOf(page);
    for (const a of hits) {
      const i = arr.findIndex((q) => q.id === a.id);
      if (i < 0) continue;
      // gomme partielle : on coupe le trait, le reste devient des traits séparés
      if (partial && a.type === 'ink') arr.splice(i, 1, ...splitInk(a, x, y, r));
      else arr.splice(i, 1);
    }
    ctx.erased += hits.length;
    v.renderAnnots(ctx.pv, page, true);
  },
  move(v, ctx, m) {
    const [lx, ly] = ctx.last;
    const d = Math.hypot(m.x - lx, m.y - ly), step = this.radius(v) * 0.6;
    for (let t = step; t < d; t += step) this.eraseAt(v, ctx, lx + ((m.x - lx) * t) / d, ly + ((m.y - ly) * t) / d);
    this.eraseAt(v, ctx, m.x, m.y);
    ctx.last = [m.x, m.y];
    this.cursor(v, ctx.pv, m.x, m.y);
  },
  up(v, ctx) {
    if (ctx.erased) v.doc.end(); else v.doc.discard();
    v.clearOverlays();
  },
  cancel(v, ctx) { this.up(v, ctx); },
  hover(v, ctx) { v.clearOverlays(); if (ctx) this.cursor(v, ctx.pv, ctx.x, ctx.y); },
  leave(v) { v.clearOverlays(); },
  cursor(v, pv, x, y) {
    live(v, pv).innerHTML = `<circle cx="${x}" cy="${y}" r="${this.radius(v)}" class="eraser-cursor" stroke-width="${1.2 / v.s}"/>`;
  },
};

// ---------- formes dessinées au glisser
function shapeFromDrag(v, kind, x0, y0, x1, y1, shift) {
  const st = v.app.state.shape;
  const base = { id: uid(), color: st.color, width: st.width, opacity: 1, dash: st.dash };
  if (kind === 'line' || kind === 'arrow') {
    if (shift) {
      const ang = Math.round(Math.atan2(y1 - y0, x1 - x0) / (Math.PI / 4)) * (Math.PI / 4);
      const L = Math.hypot(x1 - x0, y1 - y0);
      x1 = x0 + Math.cos(ang) * L; y1 = y0 + Math.sin(ang) * L;
    }
    return { ...base, type: kind, x1: x0, y1: y0, x2: x1, y2: y1 };
  }
  let w = x1 - x0, h = y1 - y0;
  if (shift) { const m = Math.max(Math.abs(w), Math.abs(h)); w = Math.sign(w || 1) * m; h = Math.sign(h || 1) * m; }
  return { ...base, type: kind, x: Math.min(x0, x0 + w), y: Math.min(y0, y0 + h), w: Math.abs(w), h: Math.abs(h), fill: st.fill, fillOpacity: st.fillOpacity, radius: kind === 'rect' ? st.radius || 0 : 0 };
}
const dragShape = (kind) => ({
  down(v, ctx) { ctx.x0 = ctx.x; ctx.y0 = ctx.y; },
  move(v, ctx, m) {
    ctx.a = shapeFromDrag(v, kind, ctx.x0, ctx.y0, m.x, m.y, m.shift);
    live(v, ctx.pv).innerHTML = annotSvg(ctx.a);
  },
  up(v, ctx) {
    v.clearOverlays();
    const a = ctx.a;
    if (!a) return;
    const bb = bbox(a);
    if (Math.max(bb.w, bb.h) < 4 / v.s + a.width) return;
    v.doc.addAnnot(pageOf(v, ctx), a, 'Forme');
  },
  cancel(v) { v.clearOverlays(); },
});

// ---------- polygone (clic par clic)
const polygon = {
  down(v, ctx) {
    const P = v.poly;
    const st = v.app.state.shape;
    if (!P || P.pageId !== ctx.pv.id) {
      v.poly = { pageId: ctx.pv.id, pv: ctx.pv, points: [[ctx.x, ctx.y]] };
    } else {
      const f0 = P.points[0];
      if (P.points.length >= 3 && Math.hypot(ctx.x - f0[0], ctx.y - f0[1]) < 9 / v.s) { this.finish(v, true); return; }
      P.points.push([ctx.x, ctx.y]);
    }
    this.preview(v, ctx.x, ctx.y, st);
  },
  hover(v, ctx) { if (v.poly && ctx && ctx.pv.id === v.poly.pageId) this.preview(v, ctx.x, ctx.y, v.app.state.shape); },
  preview(v, x, y, st) {
    const P = v.poly;
    const pts = P.points.concat([[x, y]]);
    const a = { id: 'tmp', type: 'polygon', points: pts, closed: false, color: st.color, width: st.width, dash: st.dash };
    const k = 1 / v.s;
    live(v, P.pv).innerHTML = annotSvg(a) + `<circle cx="${P.points[0][0]}" cy="${P.points[0][1]}" r="${5 * k}" class="poly-start" stroke-width="${1.5 * k}"/>`;
  },
  dblclick(v) { if (v.poly) { v.poly.points.pop(); this.finish(v, false); } },
  finish(v, closed) {
    const P = v.poly;
    v.poly = null;
    v.clearOverlays();
    if (!P) return;
    // supprime les points en double (double-clic)
    const pts = P.points.filter((p, i) => !i || Math.hypot(p[0] - P.points[i - 1][0], p[1] - P.points[i - 1][1]) > 0.5);
    if (pts.length < 2) return;
    const st = v.app.state.shape;
    v.doc.addAnnot(v.doc.pageById(P.pageId), { id: uid(), type: 'polygon', points: pts, closed: closed && pts.length >= 3, color: st.color, width: st.width, dash: st.dash, fill: st.fill, fillOpacity: st.fillOpacity, opacity: 1 }, 'Polygone');
  },
  cancelAll(v) { v.poly = null; v.clearOverlays(); },
};

// ---------- texte
const text = {
  down(v, ctx) {
    const page = pageOf(v, ctx);
    const hit = annotAt(v, page, ctx.x, ctx.y);
    if (hit && hit.type === 'text') { ctx.editExisting = hit.id; return; }
    ctx.x0 = ctx.x; ctx.y0 = ctx.y;
  },
  move(v, ctx, m) {
    if (ctx.editExisting) return;
    ctx.drag = { x: Math.min(ctx.x0, m.x), y: Math.min(ctx.y0, m.y), w: Math.abs(m.x - ctx.x0), h: Math.abs(m.y - ctx.y0) };
    live(v, ctx.pv).innerHTML = `<rect x="${ctx.drag.x}" y="${ctx.drag.y}" width="${ctx.drag.w}" height="${ctx.drag.h}" class="marquee" stroke-width="${1 / v.s}"/>`;
  },
  up(v, ctx) {
    v.clearOverlays();
    const page = pageOf(v, ctx);
    if (ctx.editExisting) { v.app.editText(v, page.id, ctx.editExisting); return; }
    const st = v.app.state.text;
    const d = ctx.drag && ctx.drag.w > 16 / v.s ? ctx.drag : null;
    const w = d ? d.w : Math.min(260, page.w - ctx.x0 - 8);
    const a = { id: uid(), type: 'text', x: d ? d.x : ctx.x0, y: d ? d.y : ctx.y0 - st.size * 0.75, w: Math.max(40, w), h: d ? d.h : 0, text: '', size: st.size, color: st.color, font: st.font, bold: st.bold, align: st.align, bg: st.bg || null };
    v.doc.addAnnot(page, a, 'Texte');
    v.app.editText(v, page.id, a.id, true);
  },
};

// ---------- note (post-it)
const note = {
  down() {},
  up(v, ctx) {
    const page = pageOf(v, ctx);
    const hit = annotAt(v, page, ctx.x, ctx.y);
    if (hit && hit.type === 'note') { v.app.openNote(v, page.id, hit.id); return; }
    const a = { id: uid(), type: 'note', x: ctx.x - 4, y: ctx.y - 20, text: '', color: v.app.state.noteColor };
    v.doc.addAnnot(page, a, 'Note');
    v.app.openNote(v, page.id, a.id, true);
  },
};

// ---------- remplacer du texte existant (cache + nouveau texte pré-rempli)
const replace = {
  down(v, ctx) { ctx.x0 = ctx.x; ctx.y0 = ctx.y; },
  move(v, ctx, m) {
    ctx.drag = { x: Math.min(ctx.x0, m.x), y: Math.min(ctx.y0, m.y), w: Math.abs(m.x - ctx.x0), h: Math.abs(m.y - ctx.y0) };
    live(v, ctx.pv).innerHTML = `<rect x="${ctx.drag.x}" y="${ctx.drag.y}" width="${ctx.drag.w}" height="${ctx.drag.h}" class="marquee replace" stroke-width="${1 / v.s}"/>`;
  },
  async hover(v, ctx) {
    if (!ctx) { v.clearOverlays(); return; }
    const page = pageOf(v, ctx);
    const items = await v.doc.textItems(page);
    const it = items.find((t) => ctx.x >= t.x && ctx.x <= t.x + t.w && ctx.y >= t.y && ctx.y <= t.y + t.h && t.str.trim());
    v.clearOverlays();
    if (it) live(v, ctx.pv).innerHTML = `<rect x="${it.x - 1}" y="${it.y - 1}" width="${it.w + 2}" height="${it.h + 2}" class="marquee replace" stroke-width="${1 / v.s}"/>`;
  },
  async up(v, ctx) {
    v.clearOverlays();
    const page = pageOf(v, ctx);
    const items = await v.doc.textItems(page);
    let r = ctx.drag && ctx.drag.w > 4 / v.s && ctx.drag.h > 4 / v.s ? ctx.drag : null;
    let picked = [];
    if (!r) {
      const it = items.find((t) => ctx.x >= t.x && ctx.x <= t.x + t.w && ctx.y >= t.y && ctx.y <= t.y + t.h && t.str.trim());
      if (!it) { v.app.toast('Clique sur une ligne de texte ou trace un cadre autour du texte à remplacer.'); return; }
      r = { x: it.x - 1, y: it.y - 1, w: it.w + 2, h: it.h + 2 };
      picked = [{ it, i0: 0, i1: it.str.length }];
    } else {
      for (const it of items) {
        if (!it.horiz || !it.str.trim()) continue;
        const midY = it.y + it.h / 2;
        if (midY < r.y || midY > r.y + r.h || it.x + it.w < r.x || it.x > r.x + r.w) continue;
        const i0 = charAt(it, r.x, false), i1 = charAt(it, r.x + r.w, true);
        if (i1 > i0) picked.push({ it, i0, i1 });
      }
    }
    // reconstitue le texte ligne par ligne
    picked.sort((p, q) => p.it.y - q.it.y || p.it.x - q.it.x);
    let txt = '', lastY = null;
    for (const { it, i0, i1 } of picked) {
      if (lastY !== null) txt += Math.abs(it.y - lastY) > it.h * 0.5 ? '\n' : (txt.endsWith(' ') ? '' : ' ');
      txt += it.str.slice(i0, i1).trim();
      lastY = it.y;
    }
    const sizes = picked.map((p) => p.it.size).sort((a, b) => a - b);
    const size = sizes.length ? Math.round(sizes[Math.floor(sizes.length / 2)] * 10) / 10 : Math.max(8, r.h * 0.7);
    const bg = v.app.sampleBg(ctx.pv, r);
    const st = v.app.state.text;
    // cadre calé pour que la ligne de base du nouveau texte tombe sur celle de l'ancien
    const a = { id: uid(), type: 'text', x: r.x - 3, y: r.y - 3, w: r.w + 6 + size * 0.5, h: r.h + 6, text: txt, size, color: st.replaceColor || '#111111', font: st.font, bold: false, align: 'left', bg };
    v.doc.addAnnot(page, a, 'Remplacement');
    v.app.editText(v, page.id, a.id, true, true);
  },
  leave(v) { v.clearOverlays(); },
};

// ---------- placement (coches, tampons, signatures, images)
const place = {
  make(v, x, y) {
    const P = v.app.state.place;
    if (!P) return null;
    const a = { ...P.template, id: uid() };
    if (a.type === 'text') { a.x = x - a.w / 2; a.y = y - (a.h || a.size * 1.6) / 2; }
    else { a.x = x - a.w / 2; a.y = y - a.h / 2; }
    return a;
  },
  hover(v, ctx) {
    v.clearOverlays();
    if (!ctx) return;
    const a = this.make(v, ctx.x, ctx.y);
    if (a) live(v, ctx.pv).innerHTML = `<g class="ghost">${annotSvg(a)}</g>`;
  },
  down() {},
  up(v, ctx) {
    v.clearOverlays();
    const a = this.make(v, ctx.x, ctx.y);
    if (!a) return;
    const page = pageOf(v, ctx);
    v.doc.addAnnot(page, a, 'Tampon');
    if (!v.app.state.place.sticky) { v.app.setTool('select'); v.select(page.id, [a.id]); }
  },
  leave(v) { v.clearOverlays(); },
};

// ---------- sélection / déplacement / redimensionnement
const select = {
  down(v, ctx) {
    const page = pageOf(v, ctx);
    const h = ctx.e.target?.dataset?.h;
    ctx.sx = ctx.x; ctx.sy = ctx.y;
    if (h && v.selection.pageId === page.id) {
      ctx.mode = 'resize'; ctx.h = h;
      ctx.from = v.selectionBox();
      ctx.orig = v.selectedAnnots();
      v.doc.begin('Redimensionner');
      return;
    }
    const hit = annotAt(v, page, ctx.x, ctx.y);
    if (hit) {
      const sel = v.selection.pageId === page.id && v.selection.ids.has(hit.id);
      if (ctx.shift && sel) { v.selection.ids.delete(hit.id); v.select(page.id, [], true); ctx.mode = 'none'; return; }
      if (!sel) v.select(page.id, [hit.id], ctx.shift);
      ctx.mode = 'move'; ctx.hit = hit;
      ctx.orig = v.selectedAnnots();
      return;
    }
    if (!ctx.shift) v.clearSelection();
    // sur du texte du PDF : sélection de texte
    const items = v.doc.textItemsSync(page);
    const p = items && v.app.state.selectMode !== 'lasso' && posAt(items, ctx.x, ctx.y, true);
    if (p) {
      const now = performance.now();
      // double / triple clic
      const multi = v._lastTextClick && now - v._lastTextClick.t < 420 && Math.hypot(ctx.x - v._lastTextClick.x, ctx.y - v._lastTextClick.y) < 6 / v.s;
      const n = multi ? v._lastTextClick.n + 1 : 1;
      v._lastTextClick = { t: now, x: ctx.x, y: ctx.y, n };
      ctx.mode = 'text'; ctx.items = items;
      const r = n === 2 ? wordAt(items, ctx.x, ctx.y) : n >= 3 ? lineAt(items, ctx.x, ctx.y) : null;
      if (r) { ctx.fixed = true; v.setTextSel({ pageId: page.id, ...r }); return; }
      if (ctx.shift && v.textSel?.pageId === page.id) v.setTextSel({ ...v.textSel, b: p });
      else v.setTextSel({ pageId: page.id, a: p, b: p });
      return;
    }
    v.setTextSel(null);
    ctx.mode = v.app.state.selectMode === 'lasso' ? 'lasso' : 'marquee';
    ctx.path = [[ctx.x, ctx.y]];
  },
  move(v, ctx, m) {
    const page = pageOf(v, ctx);
    const dx = m.x - ctx.sx, dy = m.y - ctx.sy;
    if (ctx.mode === 'move') {
      if (!ctx.started) {
        if (Math.hypot(dx, dy) * v.s < 3) return;
        ctx.started = true;
        v.doc.begin('Déplacer');
        if (m.alt) {
          // Alt + glisser : duplique
          const copies = ctx.orig.map((a) => ({ ...a, id: uid() }));
          v.doc.annotsOf(page).push(...copies);
          ctx.orig = copies;
          v.select(page.id, copies.map((a) => a.id));
        }
      }
      v.doc.annotsOf(page);
      for (const a of ctx.orig) v.doc.replaceAnnot(page, translated(a, dx, dy));
      v.renderAnnots(ctx.pv, page, true); v.renderSelection();
    } else if (ctx.mode === 'resize') {
      v.doc.annotsOf(page);
      const single = ctx.orig.length === 1 ? ctx.orig[0] : null;
      if (single && (ctx.h === 'p1' || ctx.h === 'p2')) {
        const b = { ...single };
        if (ctx.h === 'p1') { b.x1 = m.x; b.y1 = m.y; } else { b.x2 = m.x; b.y2 = m.y; }
        v.doc.replaceAnnot(page, b);
      } else {
        const f = ctx.from;
        let x0 = f.x, y0 = f.y, x1 = f.x + f.w, y1 = f.y + f.h;
        if (ctx.h.includes('w')) x0 = Math.min(x1 - 4, f.x + dx);
        if (ctx.h.includes('e')) x1 = Math.max(x0 + 4, f.x + f.w + dx);
        if (ctx.h.includes('n')) y0 = Math.min(y1 - 4, f.y + dy);
        if (ctx.h.includes('s')) y1 = Math.max(y0 + 4, f.y + f.h + dy);
        const keep = (single && ['image', 'sign', 'mark'].includes(single.type)) !== m.shift && ctx.h.length === 2;
        if (keep) {
          const r = f.w / f.h;
          let w = x1 - x0, h = y1 - y0;
          if (w / h > r) w = h * r; else h = w / r;
          if (ctx.h.includes('w')) x0 = x1 - w; else x1 = x0 + w;
          if (ctx.h.includes('n')) y0 = y1 - h; else y1 = y0 + h;
        }
        const to = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
        for (const a of ctx.orig) {
          if (a.type === 'text' && ctx.orig.length === 1) {
            // texte : on change la largeur (le texte se ré-enroule), la hauteur suit
            v.doc.replaceAnnot(page, { ...a, x: to.x, y: to.y, w: Math.max(24, to.w), h: ctx.h.includes('n') || ctx.h.includes('s') ? to.h : a.h });
          } else v.doc.replaceAnnot(page, resized(a, f, to));
        }
      }
      v.renderAnnots(ctx.pv, page, true); v.renderSelection();
    } else if (ctx.mode === 'text') {
      if (ctx.fixed) return;
      const p = posAt(ctx.items, m.x, m.y, false);
      if (p) v.setTextSel({ ...v.textSel, b: p });
    } else if (ctx.mode === 'lasso') {
      const l = ctx.path[ctx.path.length - 1];
      if (Math.hypot(m.x - l[0], m.y - l[1]) * v.s < 2) return;
      ctx.path.push([m.x, m.y]);
      live(v, ctx.pv).innerHTML = `<path d="M${ctx.path.map((q) => q.join(',')).join('L')}Z" class="marquee lasso" stroke-width="${1.2 / v.s}"/>`;
    } else if (ctx.mode === 'marquee') {
      ctx.rect = { x: Math.min(ctx.sx, m.x), y: Math.min(ctx.sy, m.y), w: Math.abs(dx), h: Math.abs(dy) };
      live(v, ctx.pv).innerHTML = `<rect x="${ctx.rect.x}" y="${ctx.rect.y}" width="${ctx.rect.w}" height="${ctx.rect.h}" class="marquee" stroke-width="${1 / v.s}"/>`;
    }
  },
  up(v, ctx) {
    const page = pageOf(v, ctx);
    if (ctx.mode === 'move' && ctx.started) v.doc.end();
    else if (ctx.mode === 'resize') v.doc.end();
    else if (ctx.mode === 'move' && ctx.hit?.type === 'note') v.app.openNote(v, page.id, ctx.hit.id);
    else if (ctx.mode === 'text') {
      if (isEmpty(v.textSel)) v.setTextSel(null);
    } else if (ctx.mode === 'lasso') {
      v.clearOverlays();
      if (ctx.path.length > 3) {
        const ids = page.annots.filter((a) => lassoHit(a, ctx.path)).map((a) => a.id);
        v.select(page.id, ids, ctx.shift);
      }
    } else if (ctx.mode === 'marquee') {
      v.clearOverlays();
      if (ctx.rect && ctx.rect.w * v.s > 3) {
        const ids = page.annots.filter((a) => intersectsRect(a, ctx.rect)).map((a) => a.id);
        v.select(page.id, ids, ctx.shift);
      }
    }
    v.app.onSelection?.(v);
  },
  cancel(v, ctx) { if (ctx.mode === 'move' && ctx.started) v.doc.end(); else if (ctx.mode === 'resize') v.doc.end(); v.clearOverlays(); },
  dblclick(v, ctx) {
    if (!ctx) return;
    const page = pageOf(v, ctx);
    const hit = annotAt(v, page, ctx.x, ctx.y);
    if (hit?.type === 'text') v.app.editText(v, page.id, hit.id);
    else if (hit?.type === 'note') v.app.openNote(v, page.id, hit.id);
  },
  hover(v, ctx) {
    if (!ctx) return;
    const h = ctx.e.target?.dataset?.h;
    let cur = '';
    if (h) cur = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', p1: 'grab', p2: 'grab' }[h];
    else if (annotAt(v, pageOf(v, ctx), ctx.x, ctx.y)) cur = 'move';
    else {
      const items = v.doc.textItemsSync(pageOf(v, ctx));
      if (items && posAt(items, ctx.x, ctx.y, true)) cur = 'text';
    }
    v.el.style.cursor = cur;
  },
  leave(v) { v.el.style.cursor = ''; },
};

// lasso : l'objet est pris si son centre ou la majorité de ses points est dans le tracé
function inPoly(poly, x, y) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    if ((poly[i][1] > y) !== (poly[j][1] > y) && x < ((poly[j][0] - poly[i][0]) * (y - poly[i][1])) / (poly[j][1] - poly[i][1]) + poly[i][0]) inside = !inside;
  }
  return inside;
}
function lassoHit(a, poly) {
  const b = bbox(a);
  if (inPoly(poly, b.x + b.w / 2, b.y + b.h / 2)) return true;
  const pts = a.points || [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]];
  const step = Math.max(1, Math.floor(pts.length / 24));
  let n = 0, k = 0;
  for (let i = 0; i < pts.length; i += step) { n++; if (inPoly(poly, pts[i][0], pts[i][1])) k++; }
  return k / n > 0.5;
}

const hand = {};

// ---------- mesures à l'échelle
const snap45 = (x0, y0, x1, y1) => {
  const ang = Math.round(Math.atan2(y1 - y0, x1 - x0) / (Math.PI / 4)) * (Math.PI / 4);
  const L = Math.hypot(x1 - x0, y1 - y0);
  return [x0 + Math.cos(ang) * L, y0 + Math.sin(ang) * L];
};
const measure = {
  kind: (v) => v.app.state.measureKind || 'distance',
  make(v, page, points, kind) {
    const st = v.app.state.measure || {};
    return { id: uid(), type: 'measure', kind, points, color: st.color || '#e5484d', width: st.width || 1.5, opacity: 1, fontSize: st.fontSize || 10, scale: page.scale || DEFAULT_SCALE };
  },
  down(v, ctx) {
    const kind = this.kind(v), page = pageOf(v, ctx);
    if (kind === 'distance') { ctx.x0 = ctx.x; ctx.y0 = ctx.y; ctx.page = page; return; }
    const M = v.mpoly;
    if (!M || M.pageId !== page.id || M.kind !== kind) v.mpoly = { pageId: page.id, pv: ctx.pv, points: [[ctx.x, ctx.y]], kind };
    else {
      const f0 = M.points[0];
      if (kind === 'area' && M.points.length >= 3 && Math.hypot(ctx.x - f0[0], ctx.y - f0[1]) < 9 / v.s) { this.finish(v); return; }
      let [x, y] = [ctx.x, ctx.y];
      if (ctx.shift) [x, y] = snap45(...M.points.at(-1), x, y);
      M.points.push([x, y]);
    }
    this.preview(v, ctx.x, ctx.y, ctx.shift);
  },
  move(v, ctx, m) {
    if (this.kind(v) !== 'distance') return;
    let [x1, y1] = [m.x, m.y];
    if (m.shift) [x1, y1] = snap45(ctx.x0, ctx.y0, x1, y1);
    ctx.a = this.make(v, ctx.page, [[ctx.x0, ctx.y0], [x1, y1]], 'distance');
    live(v, ctx.pv).innerHTML = annotSvg(ctx.a);
  },
  up(v, ctx) {
    if (this.kind(v) !== 'distance') return;
    v.clearOverlays();
    if (!ctx.a || polyLength(ctx.a.points) * v.s < 4) return;
    v.doc.addAnnot(ctx.page, ctx.a, 'Mesure');
  },
  hover(v, ctx) { if (v.mpoly && ctx && ctx.pv.id === v.mpoly.pageId) this.preview(v, ctx.x, ctx.y, ctx.shift); },
  preview(v, x, y, shift) {
    const M = v.mpoly;
    const page = v.doc.pageById(M.pageId);
    if (shift) [x, y] = snap45(...M.points.at(-1), x, y);
    const a = this.make(v, page, M.points.concat([[x, y]]), M.kind);
    const k = 1 / v.s;
    live(v, M.pv).innerHTML = annotSvg(a) + (M.kind === 'area' ? `<circle cx="${M.points[0][0]}" cy="${M.points[0][1]}" r="${5 * k}" class="poly-start" stroke-width="${1.5 * k}"/>` : '');
  },
  dblclick(v) { if (v.mpoly) { v.mpoly.points.pop(); this.finish(v); } },
  finish(v) {
    const M = v.mpoly;
    v.mpoly = null;
    v.clearOverlays();
    if (!M) return;
    const pts = M.points.filter((p, i) => !i || Math.hypot(p[0] - M.points[i - 1][0], p[1] - M.points[i - 1][1]) > 0.5);
    if (pts.length < (M.kind === 'area' ? 3 : 2)) return;
    const page = v.doc.pageById(M.pageId);
    v.doc.addAnnot(page, this.make(v, page, pts, M.kind), M.kind === 'area' ? 'Surface' : 'Longueur');
  },
  cancelAll(v) { v.mpoly = null; v.clearOverlays(); },
};
// étalonnage : on trace une cote connue, puis on saisit sa vraie longueur
const calibrate = {
  down(v, ctx) { ctx.x0 = ctx.x; ctx.y0 = ctx.y; },
  move(v, ctx, m) {
    let [x1, y1] = [m.x, m.y];
    if (m.shift) [x1, y1] = snap45(ctx.x0, ctx.y0, x1, y1);
    ctx.end = [x1, y1];
    const k = 1 / v.s;
    live(v, ctx.pv).innerHTML = `<line x1="${ctx.x0}" y1="${ctx.y0}" x2="${x1}" y2="${y1}" stroke="#e0a400" stroke-width="${2 * k}" stroke-dasharray="${6 * k} ${4 * k}"/><circle cx="${ctx.x0}" cy="${ctx.y0}" r="${4 * k}" fill="#e0a400"/><circle cx="${x1}" cy="${y1}" r="${4 * k}" fill="#e0a400"/>`;
  },
  up(v, ctx) {
    if (!ctx.end || Math.hypot(ctx.end[0] - ctx.x0, ctx.end[1] - ctx.y0) * v.s < 8) { v.clearOverlays(); v.app.toast('Trace une ligne sur une dimension connue du plan.'); return; }
    v.app.askCalibration(v, pageOf(v, ctx), Math.hypot(ctx.end[0] - ctx.x0, ctx.end[1] - ctx.y0));
  },
};

export const TOOLS = {
  select, hand, pen, eraser, polygon, text, note, replace, place, measure, calibrate,
  rect: dragShape('rect'), ellipse: dragShape('ellipse'), line: dragShape('line'), arrow: dragShape('arrow'),
};
