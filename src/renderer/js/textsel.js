// Sélection du texte du PDF (copier, surligner, souligner, barrer)
import { subRect } from './pdfio.js';
import { charAt } from './tools.js';

const usable = (it) => it.str && it.str.trim();

// position (élément, caractère) sous un point ; strict = le point doit être sur du texte
export function posAt(items, x, y, strict = false) {
  let best = null, bestD = Infinity;
  items.forEach((it, i) => {
    if (!usable(it)) return;
    const pad = Math.max(1.5, it.h * 0.15);
    const inY = y >= it.y - pad && y <= it.y + it.h + pad;
    const inX = x >= it.x - pad && x <= it.x + it.w + pad;
    if (inX && inY) { best = { i, d: -1 }; bestD = -1; return; }
    if (strict) return;
    // distance : priorité à la même ligne
    const dy = inY ? 0 : Math.min(Math.abs(y - it.y), Math.abs(y - it.y - it.h));
    const dx = inX ? 0 : Math.min(Math.abs(x - it.x), Math.abs(x - it.x - it.w));
    const d = dy * 4 + dx;
    if (d < bestD) { bestD = d; best = { i, d }; }
  });
  if (!best) return null;
  const it = items[best.i];
  let c = it.horiz ? charAt(it, x, false) : Math.round(((y - it.y) / (it.h || 1)) * it.str.length);
  if (it.dir < 0) c = it.str.length - c;
  return { i: best.i, c: Math.max(0, Math.min(it.str.length, c)) };
}
const cmp = (a, b) => a.i - b.i || a.c - b.c;
export function ordered(sel) { return cmp(sel.a, sel.b) <= 0 ? [sel.a, sel.b] : [sel.b, sel.a]; }
export function isEmpty(sel) { return !sel || cmp(sel.a, sel.b) === 0; }

// parcours des morceaux d'éléments couverts par la sélection
function pieces(items, sel) {
  const [a, b] = ordered(sel);
  const out = [];
  for (let i = a.i; i <= b.i; i++) {
    const it = items[i];
    if (!it || !it.str) continue;
    const c0 = i === a.i ? a.c : 0, c1 = i === b.i ? b.c : it.str.length;
    if (c1 > c0) out.push({ it, c0, c1 });
  }
  return out;
}
// rectangles fusionnés par ligne
export function selRects(items, sel) {
  const rects = pieces(items, sel).map(({ it, c0, c1 }) => subRect(it, c0, c1));
  const lines = [];
  for (const r of rects) {
    const ln = lines.find((l) => Math.abs(l[1] + l[3] / 2 - (r[1] + r[3] / 2)) < Math.min(l[3], r[3]) * 0.5 && r[0] <= l[0] + l[2] + r[3] * 1.2 && r[0] + r[2] >= l[0] - r[3] * 1.2);
    if (ln) {
      const x0 = Math.min(ln[0], r[0]), y0 = Math.min(ln[1], r[1]), x1 = Math.max(ln[0] + ln[2], r[0] + r[2]), y1 = Math.max(ln[1] + ln[3], r[1] + r[3]);
      ln[0] = x0; ln[1] = y0; ln[2] = x1 - x0; ln[3] = y1 - y0;
    } else lines.push([...r]);
  }
  return lines;
}
export function selText(items, sel) {
  let s = '', last = null;
  for (const { it, c0, c1 } of pieces(items, sel)) {
    if (last) {
      const newLine = last.eol || Math.abs((it.y + it.h / 2) - (last.y + last.h / 2)) > Math.min(it.h, last.h) * 0.6;
      if (newLine) s = s.replace(/[ \t]+$/, '') + '\n';
      else if (!/\s$/.test(s) && !/^\s/.test(it.str.slice(c0)) && it.x - (last.x + last.w) > it.h * 0.15) s += ' ';
    }
    s += it.str.slice(c0, c1);
    last = it;
  }
  return s.replace(/-\n(?=\p{Ll})/gu, '').trim();
}
// mot sous un point (double-clic)
export function wordAt(items, x, y) {
  const p = posAt(items, x, y, true);
  if (!p) return null;
  const s = items[p.i].str;
  let c0 = Math.min(p.c, s.length - 1), c1 = c0;
  const isW = (ch) => /[\p{L}\p{N}_'’-]/u.test(ch);
  if (!isW(s[c0]) && c0 > 0 && isW(s[c0 - 1])) c0--;
  c1 = c0;
  while (c0 > 0 && isW(s[c0 - 1])) c0--;
  while (c1 < s.length && isW(s[c1])) c1++;
  if (c1 === c0) c1 = Math.min(s.length, c0 + 1);
  return { a: { i: p.i, c: c0 }, b: { i: p.i, c: c1 } };
}
// ligne entière (triple-clic)
export function lineAt(items, x, y) {
  const p = posAt(items, x, y, true);
  if (!p) return null;
  const it = items[p.i];
  const mid = it.y + it.h / 2;
  let i0 = p.i, i1 = p.i;
  while (i0 > 0 && Math.abs(items[i0 - 1].y + items[i0 - 1].h / 2 - mid) < it.h * 0.5) i0--;
  while (i1 < items.length - 1 && Math.abs(items[i1 + 1].y + items[i1 + 1].h / 2 - mid) < it.h * 0.5) i1++;
  return { a: { i: i0, c: 0 }, b: { i: i1, c: items[i1].str.length } };
}
