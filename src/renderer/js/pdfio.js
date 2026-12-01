// Entrées/sorties PDF : pdf.js pour l'affichage, pdf-lib pour l'écriture des annotations PDF standard.
import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument, PDFName, PDFHexString, PDFArray, PDFDict, PDFNumber, StandardFonts, degrees, rgb } from 'pdf-lib';
import { labelGeom, endTicks, measureValue } from './measure.js';
import { inkOutline, textLayout, textBaseline, arrowHead, signStrokes, FONTS, TEXT_PAD, bbox, markupLines } from './annots.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = './dist/pdf.worker.min.mjs';
export { pdfjsLib };

const KEY = PDFName.of('StalisData');
// PDF annotés avant le changement de nom (Vega) : toujours relus comme éditables
const LEGACY_KEY = PDFName.of('VegaData');

// ---------- chargement d'une source : on retire nos annotations (elles redeviennent éditables dans l'app)
export async function loadSource(bytes) {
  bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const annots = new Map();
  let clean = bytes;
  let encrypted = false;
  try {
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
    encrypted = doc.isEncrypted;
    if (!encrypted) {
      let found = false;
      doc.getPages().forEach((page, i) => {
        const arr = page.node.Annots();
        if (!arr) return;
        for (let k = arr.size() - 1; k >= 0; k--) {
          const d = arr.lookup(k);
          if (!(d instanceof PDFDict)) continue;
          const v = d.get(KEY) || d.get(LEGACY_KEY);
          if (!v) continue;
          try {
            const data = JSON.parse(v.decodeText());
            if (!annots.has(i)) annots.set(i, []);
            annots.get(i).unshift(data);
          } catch { /* annotation illisible : ignorée */ }
          arr.remove(k);
          found = true;
        }
      });
      if (found) clean = await doc.save({ updateFieldAppearances: false });
    }
  } catch (e) {
    console.warn('pdf-lib n’a pas pu analyser le fichier, ouverture en lecture seule des annotations', e);
  }
  const pdfjs = await openPdfjs(clean);
  return { bytes: clean, pdfjs, annots, encrypted };
}
export function openPdfjs(bytes) {
  return pdfjsLib.getDocument({
    data: bytes.slice(),
    isEvalSupported: false,
    enableXfa: false,
    cMapUrl: './dist/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: './dist/standard_fonts/',
    wasmUrl: './dist/wasm/',
    iccUrl: './dist/iccs/',
  }).promise;
}

// ---------- pages vierges (blanc, lignes, quadrillage, points)
export async function makeBlankPage(w, h, style = 'blank') {
  const doc = await PDFDocument.create();
  const page = doc.addPage([w, h]);
  const c = rgb(0.78, 0.82, 0.9);
  if (style === 'lined') {
    for (let y = h - 72; y > 36; y -= 22) page.drawLine({ start: { x: 36, y }, end: { x: w - 36, y }, thickness: 0.6, color: c });
    page.drawLine({ start: { x: 72, y: 20 }, end: { x: 72, y: h - 20 }, thickness: 0.8, color: rgb(0.95, 0.6, 0.6) });
  } else if (style === 'grid') {
    for (let x = 18; x < w; x += 18) page.drawLine({ start: { x, y: 0 }, end: { x, y: h }, thickness: 0.35, color: c });
    for (let y = 18; y < h; y += 18) page.drawLine({ start: { x: 0, y }, end: { x: w, y }, thickness: 0.35, color: c });
  } else if (style === 'dots') {
    for (let x = 18; x < w; x += 18) for (let y = 18; y < h; y += 18) page.drawCircle({ x, y, size: 0.8, color: rgb(0.62, 0.67, 0.76) });
  }
  return doc.save();
}

// ---------- géométrie vue -> espace utilisateur PDF
function viewToPdfMatrix(cropBox, rot) {
  const { x, y, width: W, height: H } = cropBox;
  const x0 = x, y0 = y, x1 = x + W, y1 = y + H;
  switch (((rot % 360) + 360) % 360) {
    case 90: return [0, 1, 1, 0, x0, y0];
    case 180: return [-1, 0, 0, 1, x1, y0];
    case 270: return [0, -1, -1, 0, x1, y1];
    default: return [1, 0, 0, -1, x0, y1];
  }
}
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const n = (v) => (Math.round(v * 1000) / 1000).toString();
function hexToRgb(hex) {
  const h = (hex || '#000000').replace('#', '');
  const v = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.padEnd(6, '0');
  return [parseInt(v.slice(0, 2), 16) / 255, parseInt(v.slice(2, 4), 16) / 255, parseInt(v.slice(4, 6), 16) / 255];
}
const rg = (hex) => hexToRgb(hex).map(n).join(' ') + ' rg';
const RG = (hex) => hexToRgb(hex).map(n).join(' ') + ' RG';

function outlineOps(pts) {
  const len = pts.length;
  if (len < 2) return '';
  if (len < 4) return `${n(pts[0][0])} ${n(pts[0][1])} m ` + pts.slice(1).map((p) => `${n(p[0])} ${n(p[1])} l`).join(' ') + ' h f\n';
  let s = `${n(pts[0][0])} ${n(pts[0][1])} m `;
  let cur = pts[0];
  for (let i = 1; i < len; i++) {
    const c = pts[i], nx = pts[(i + 1) % len];
    const end = [(c[0] + nx[0]) / 2, (c[1] + nx[1]) / 2];
    const c1 = [cur[0] + (2 / 3) * (c[0] - cur[0]), cur[1] + (2 / 3) * (c[1] - cur[1])];
    const c2 = [end[0] + (2 / 3) * (c[0] - end[0]), end[1] + (2 / 3) * (c[1] - end[1])];
    s += `${n(c1[0])} ${n(c1[1])} ${n(c2[0])} ${n(c2[1])} ${n(end[0])} ${n(end[1])} c `;
    cur = end;
  }
  return s + 'h f\n';
}
function ellipseOps(cx, cy, rx, ry) {
  const k = 0.5522847498;
  return `${n(cx + rx)} ${n(cy)} m ${n(cx + rx)} ${n(cy + ry * k)} ${n(cx + rx * k)} ${n(cy + ry)} ${n(cx)} ${n(cy + ry)} c ` +
    `${n(cx - rx * k)} ${n(cy + ry)} ${n(cx - rx)} ${n(cy + ry * k)} ${n(cx - rx)} ${n(cy)} c ` +
    `${n(cx - rx)} ${n(cy - ry * k)} ${n(cx - rx * k)} ${n(cy - ry)} ${n(cx)} ${n(cy - ry)} c ` +
    `${n(cx + rx * k)} ${n(cy - ry)} ${n(cx + rx)} ${n(cy - ry * k)} ${n(cx + rx)} ${n(cy)} c h`;
}

// ---------- export
export async function exportDocument(doc, { flatten = false } = {}) {
  const getBytes = async (src) => {
    if (src.pdfjs && src.pdfjs.annotationStorage && src.pdfjs.annotationStorage.size > 0) {
      try { return await src.pdfjs.saveDocument(); } catch (e) { console.warn('saveDocument', e); }
    }
    return src.bytes;
  };
  const primary = doc.sources.get(doc.primarySrc);
  if (primary.encrypted) throw new Error('Ce PDF est chiffré / protégé : Stalis ne peut pas le réécrire.');
  const out = await PDFDocument.load(await getBytes(primary), { ignoreEncryption: false, updateMetadata: false });
  const basePages = out.getPages();
  const used = new Set();
  const loaded = new Map();
  const finalPages = [];
  for (const p of doc.pages) {
    if (p.src === doc.primarySrc && !used.has(p.index)) {
      used.add(p.index);
      finalPages.push(basePages[p.index]);
    } else if (p.src === doc.primarySrc) {
      const [cp] = await out.copyPages(out, [p.index]);
      finalPages.push(cp);
    } else {
      if (!loaded.has(p.src)) {
        const s = doc.sources.get(p.src);
        if (s.encrypted) throw new Error('Un des PDF fusionnés est protégé et ne peut pas être réécrit.');
        loaded.set(p.src, await PDFDocument.load(await getBytes(s), { updateMetadata: false }));
      }
      const [cp] = await out.copyPages(loaded.get(p.src), [p.index]);
      finalPages.push(cp);
    }
  }
  for (let i = out.getPageCount() - 1; i >= 0; i--) out.removePage(i);
  finalPages.forEach((pg) => out.addPage(pg));

  const fontCache = new Map();
  const getFont = async (name) => {
    if (!fontCache.has(name)) fontCache.set(name, await out.embedFont(StandardFonts[{
      Helvetica: 'Helvetica', 'Helvetica-Bold': 'HelveticaBold', 'Times-Roman': 'TimesRoman', 'Times-Bold': 'TimesRomanBold', Courier: 'Courier', 'Courier-Bold': 'CourierBold',
    }[name]]));
    return fontCache.get(name);
  };
  const imgCache = new Map();

  for (let i = 0; i < doc.pages.length; i++) {
    const p = doc.pages[i];
    const page = out.getPage(i);
    page.setRotation(degrees(p.rotation));
    const M = viewToPdfMatrix(page.getCropBox(), p.rotation);
    const flatOps = [];
    for (const a of p.annots) {
      const built = await buildAnnot(out, a, M, getFont, imgCache);
      if (!built) continue;
      if (flatten) {
        const name = page.node.newXObject('VgF', built.apRef);
        flatOps.push(`q ${name} Do Q`);
      } else {
        built.dict.set(PDFName.of('P'), page.ref);
        page.node.addAnnot(out.context.register(built.dict));
      }
    }
    // texte OCR : couche de texte invisible (mode de rendu 3), cherchable et copiable dans tous les lecteurs
    const ocr = doc.ocrItems?.get(`${p.src}:${p.index}`);
    if (ocr && ocr.words.length) {
      const font = await getFont('Helvetica');
      page.node.normalize();
      const fname = page.node.newFontDictionary('VgOcr', font.ref);
      const Mo = viewToPdfMatrix(page.getCropBox(), ocr.rotation);
      let s = `BT 3 Tr ${fname} 1 Tf\n`;
      for (const w of ocr.words) {
        const str = sanitize(font, w.str);
        if (!str.trim()) continue;
        const size = Math.max(1, w.h * 0.82);
        const tw = font.widthOfTextAtSize(str, size) || 1;
        const sx = w.w / tw; // étire le mot pour qu'il couvre sa boîte
        const [px, py] = apply(Mo, w.x, w.y + w.h * 0.8);
        // axes du texte : x de la vue, et « haut » = -y de la vue
        const a1 = Mo[0] * size * sx, b1 = Mo[1] * size * sx, c1 = -Mo[2] * size, d1 = -Mo[3] * size;
        s += `${n(a1)} ${n(b1)} ${n(c1)} ${n(d1)} ${n(px)} ${n(py)} Tm ${font.encodeText(str).toString()} Tj\n`;
      }
      flatOps.push(s + 'ET');
    }
    if (flatOps.length) {
      page.node.normalize();
      const start = out.context.register(out.context.stream('q\n'));
      const end = out.context.register(out.context.flateStream('Q\n' + flatOps.join('\n') + '\n'));
      page.node.wrapContentStreams(start, end);
    }
  }
  out.setProducer('Stalis');
  out.setModificationDate(new Date());
  return out.save({ updateFieldAppearances: false });
}

async function buildAnnot(out, a, M, getFont, imgCache) {
  const ctx = out.context;
  const bb = bbox(a);
  const pad = 2 + (a.width || 0);
  const corners = [[bb.x - pad, bb.y - pad], [bb.x + bb.w + pad, bb.y - pad], [bb.x - pad, bb.y + bb.h + pad], [bb.x + bb.w + pad, bb.y + bb.h + pad]].map(([x, y]) => apply(M, x, y));
  const rect = [Math.min(...corners.map((c) => c[0])), Math.min(...corners.map((c) => c[1])), Math.max(...corners.map((c) => c[0])), Math.max(...corners.map((c) => c[1]))];
  const res = {};
  const gs = {};
  let gsN = 0;
  const gstate = (strokeA, fillA, multiply) => {
    const k = `G${gsN++}`;
    gs[k] = ctx.obj({ Type: 'ExtGState', CA: strokeA, ca: fillA, ...(multiply ? { BM: 'Multiply' } : {}) });
    return `/${k} gs`;
  };
  let body = '';
  const extra = {};
  const op = a.opacity ?? 1;
  const pdfPt = (x, y) => apply(M, x, y);
  let subtype = 'Square';

  switch (a.type) {
    case 'ink': {
      subtype = 'Ink';
      body += `${gstate(op, op, a.highlighter)} ${rg(a.color)}\n` + outlineOps(inkOutline(a.points, a));
      extra.InkList = [a.points.flatMap((q) => pdfPt(q[0], q[1]))];
      extra.BS = { W: a.width, S: 'S' };
      break;
    }
    case 'highlight': {
      const lineMode = a.mode === 'underline' || a.mode === 'strike';
      subtype = a.mode === 'underline' ? 'Underline' : a.mode === 'strike' ? 'StrikeOut' : 'Highlight';
      if (lineMode) body += `${gstate(op, op)} ${rg(a.color)}\n` + markupLines(a).map(([x, y, w, t]) => `${n(x)} ${n(y)} ${n(w)} ${n(t)} re f`).join('\n') + '\n';
      else body += `${gstate(op, op, true)} ${rg(a.color)}\n` + a.rects.map(([x, y, w, h]) => `${n(x)} ${n(y)} ${n(w)} ${n(h)} re f`).join('\n') + '\n';
      extra.QuadPoints = a.rects.flatMap(([x, y, w, h]) => [...pdfPt(x, y), ...pdfPt(x + w, y), ...pdfPt(x, y + h), ...pdfPt(x + w, y + h)]);
      break;
    }
    case 'rect': case 'ellipse': {
      subtype = a.type === 'rect' ? 'Square' : 'Circle';
      const shape = a.type === 'rect'
        ? (a.radius ? roundRect(a.x, a.y, a.w, a.h, a.radius) : `${n(a.x)} ${n(a.y)} ${n(a.w)} ${n(a.h)} re`)
        : ellipseOps(a.x + a.w / 2, a.y + a.h / 2, Math.abs(a.w / 2), Math.abs(a.h / 2));
      if (a.fill) body += `q ${gstate(1, a.fillOpacity ?? 1)} ${rg(a.fill)} ${shape} f Q\n`;
      if (a.width > 0) body += `q ${gstate(op, op)} ${RG(a.color)} ${n(a.width)} w 1 j 1 J ${a.dash ? `[${n(a.width * 3)} ${n(a.width * 2)}] 0 d` : ''} ${shape} S Q\n`;
      extra.BS = { W: a.width, S: a.dash ? 'D' : 'S' };
      if (a.fill) extra.IC = hexToRgb(a.fill);
      break;
    }
    case 'line': case 'arrow': {
      subtype = 'Line';
      const h = a.type === 'arrow' ? arrowHead(a) : null;
      const ex = h ? h.base : [a.x2, a.y2];
      body += `q ${gstate(op, op)} ${RG(a.color)} ${rg(a.color)} ${n(a.width)} w 1 J 1 j ${a.dash ? `[${n(a.width * 3)} ${n(a.width * 2)}] 0 d` : ''} ${n(a.x1)} ${n(a.y1)} m ${n(ex[0])} ${n(ex[1])} l S Q\n`;
      if (h) body += `q ${gstate(op, op)} ${rg(a.color)} ${RG(a.color)} ${n(Math.max(1, a.width * 0.6))} w 1 j ${n(h.tip[0])} ${n(h.tip[1])} m ${n(h.left[0])} ${n(h.left[1])} l ${n(h.right[0])} ${n(h.right[1])} l h B Q\n`;
      extra.L = [...pdfPt(a.x1, a.y1), ...pdfPt(a.x2, a.y2)];
      extra.LE = ['None', a.type === 'arrow' ? 'ClosedArrow' : 'None'];
      extra.BS = { W: a.width, S: a.dash ? 'D' : 'S' };
      break;
    }
    case 'polygon': {
      subtype = a.closed ? 'Polygon' : 'PolyLine';
      const path = a.points.map((q, i) => `${n(q[0])} ${n(q[1])} ${i ? 'l' : 'm'}`).join(' ') + (a.closed ? ' h' : '');
      if (a.fill && a.closed) body += `q ${gstate(1, a.fillOpacity ?? 1)} ${rg(a.fill)} ${path} f Q\n`;
      body += `q ${gstate(op, op)} ${RG(a.color)} ${n(a.width)} w 1 j 1 J ${a.dash ? `[${n(a.width * 3)} ${n(a.width * 2)}] 0 d` : ''} ${path} S Q\n`;
      extra.Vertices = a.points.flatMap((q) => pdfPt(q[0], q[1]));
      extra.BS = { W: a.width, S: 'S' };
      break;
    }
    case 'measure': {
      const P = a.points;
      subtype = a.kind === 'area' ? 'Polygon' : a.kind === 'path' ? 'PolyLine' : 'Line';
      const path = P.map((q, i) => `${n(q[0])} ${n(q[1])} ${i ? 'l' : 'm'}`).join(' ') + (a.kind === 'area' ? ' h' : '');
      if (a.kind === 'area') body += `q ${gstate(1, 0.13)} ${rg(a.color)} ${path} f Q\n`;
      body += `q ${gstate(op, op)} ${RG(a.color)} ${n(a.width)} w 1 j 1 J ${path} S ` + endTicks(a).map(([x0, y0, x1, y1]) => `${n(x0)} ${n(y0)} m ${n(x1)} ${n(y1)} l S`).join(' ') + ' Q\n';
      if (a.kind !== 'distance') { const r = Math.max(1.6, a.width * 1.1); body += `q ${rg(a.color)} ` + P.map((q) => ellipseOps(q[0], q[1], r, r) + ' f').join(' ') + ' Q\n'; }
      if (P.length >= 2) {
        const L = labelGeom(a), fs = a.fontSize || 10;
        const font = await getFont('Helvetica-Bold');
        const safe = sanitize(font, L.text);
        const tw = font.widthOfTextAtSize(safe, fs);
        const c = Math.cos(L.angle), s = Math.sin(L.angle);
        const cm = `${n(c)} ${n(s)} ${n(-s)} ${n(c)} ${n(L.cx)} ${n(L.cy)} cm`;
        body += `q ${cm} ${gstate(1, 0.92)} 1 1 1 rg ${RG(a.color)} 0.8 w ${roundRect(-L.w / 2, -L.h / 2, L.w, L.h, L.h / 2)} B Q\n`;
        body += `q ${cm} ${rg(a.color)} BT /F1 ${n(fs)} Tf 1 0 0 -1 ${n(-tw / 2)} ${n(fs * 0.36)} Tm ${font.encodeText(safe).toString()} Tj ET Q\n`;
        res.Font = { F1: font.ref };
      }
      if (subtype === 'Line') extra.L = [...pdfPt(P[0][0], P[0][1]), ...pdfPt(P.at(-1)[0], P.at(-1)[1])];
      else extra.Vertices = P.flatMap((q) => pdfPt(q[0], q[1]));
      const mv = measureValue(a);
      extra.Contents = PDFHexString.fromText(mv.main + (mv.sub ? ` (${mv.sub})` : ''));
      extra.BS = { W: a.width, S: 'S' };
      break;
    }
    case 'text': {
      subtype = 'FreeText';
      const fdef = FONTS[a.font || 'sans'];
      const font = await getFont(a.bold ? fdef.pdfBold : fdef.pdf);
      const L = textLayout(a);
      if (a.bg) body += `q ${rg(a.bg)} ${n(a.x)} ${n(a.y)} ${n(a.w)} ${n(L.h)} re f Q\n`;
      if (a.border) body += `q ${RG(a.color)} 2 w ${roundRect(a.x + 1, a.y + 1, a.w - 2, L.h - 2, 4)} S Q\n`;
      body += `q ${rg(a.color)}\n`;
      L.lines.forEach((line, i) => {
        const safe = sanitize(font, line);
        if (!safe) return;
        let x = a.x + TEXT_PAD;
        const tw = font.widthOfTextAtSize(safe, a.size);
        if (a.align === 'center') x = a.x + (a.w - tw) / 2;
        else if (a.align === 'right') x = a.x + a.w - TEXT_PAD - tw;
        const skew = a.italic ? ' 0.21' : ' 0';
        body += `BT /F1 ${n(a.size)} Tf 1 0${skew} -1 ${n(x)} ${n(textBaseline(a, L, i))} Tm ${font.encodeText(safe).toString()} Tj ET\n`;
      });
      body += 'Q\n';
      res.Font = { F1: font.ref };
      extra.DA = PDFHexString.fromText(`/Helv ${a.size} Tf ${hexToRgb(a.color).map(n).join(' ')} rg`);
      extra.Contents = PDFHexString.fromText(a.text || '');
      break;
    }
    case 'note': {
      subtype = 'Text';
      body += `q ${rg(a.color)} 0 0 0 RG 0.6 w ${roundRect(a.x + 1, a.y + 2, 20, 15, 2)} B ` +
        `${n(a.x + 7)} ${n(a.y + 17)} m ${n(a.x + 5)} ${n(a.y + 21)} l ${n(a.x + 11)} ${n(a.y + 17)} l h B ` +
        `0.2 0.2 0.2 RG 1.1 w 1 J ${[7, 10.5, 14].map((yy, k) => `${n(a.x + 5)} ${n(a.y + yy)} m ${n(a.x + (k === 2 ? 12 : 17))} ${n(a.y + yy)} l`).join(' ')} S Q\n`;
      extra.Contents = PDFHexString.fromText(a.text || '');
      extra.Name = 'Comment';
      extra.Open = false;
      break;
    }
    case 'mark': {
      if (a.kind === 'dot') {
        subtype = 'Circle';
        const r = Math.min(a.w, a.h) / 2.6;
        body += `q ${rg(a.color)} ${ellipseOps(a.x + a.w / 2, a.y + a.h / 2, r, r)} f Q\n`;
        extra.IC = hexToRgb(a.color);
      } else {
        subtype = 'Ink';
        const segs = a.kind === 'check'
          ? [[[0.08, 0.55], [0.38, 0.88], [0.94, 0.12]]]
          : [[[0.12, 0.12], [0.88, 0.88]], [[0.88, 0.12], [0.12, 0.88]]];
        body += `q ${RG(a.color)} ${n(a.width)} w 1 J 1 j ` + segs.map((s) => s.map(([u, v], k) => `${n(a.x + u * a.w)} ${n(a.y + v * a.h)} ${k ? 'l' : 'm'}`).join(' ') + ' S').join(' ') + ' Q\n';
        extra.InkList = segs.map((s) => s.flatMap(([u, v]) => pdfPt(a.x + u * a.w, a.y + v * a.h)));
        extra.BS = { W: a.width, S: 'S' };
      }
      break;
    }
    case 'sign': {
      subtype = 'Ink';
      const strokes = signStrokes(a);
      body += `q ${rg(a.color)}\n` + strokes.map((s) => outlineOps(inkOutline(s, { width: a.width, pressure: true }))).join('') + 'Q\n';
      extra.InkList = strokes.map((s) => s.flatMap((q) => pdfPt(q[0], q[1])));
      extra.BS = { W: a.width, S: 'S' };
      break;
    }
    case 'image': {
      subtype = 'Stamp';
      let img = imgCache.get(a.src);
      if (!img) {
        const bytes = dataUrlBytes(a.src);
        img = /^data:image\/jpe?g/.test(a.src) ? await out.embedJpg(bytes) : await out.embedPng(bytes);
        imgCache.set(a.src, img);
      }
      body += `q ${n(a.w)} 0 0 ${n(-a.h)} ${n(a.x)} ${n(a.y + a.h)} cm /Im0 Do Q\n`;
      res.XObject = { Im0: img.ref };
      break;
    }
    default: return null;
  }

  if (Object.keys(gs).length) res.ExtGState = gs;
  const content = `q ${M.map(n).join(' ')} cm\n${body}Q\n`;
  const ap = ctx.flateStream(content, { Type: 'XObject', Subtype: 'Form', BBox: rect, Resources: res });
  const apRef = ctx.register(ap);

  const color = a.type === 'image' ? undefined : hexToRgb(a.color || '#000000');
  const dict = ctx.obj({
    Type: 'Annot',
    Subtype: subtype,
    Rect: rect,
    F: 4,
    NM: PDFHexString.fromText(a.id),
    M: PDFHexString.fromText(pdfDate(new Date())),
    T: PDFHexString.fromText('Stalis'),
    ...(color ? { C: color } : {}),
    ...(a.type !== 'image' && op < 1 ? { CA: op } : {}),
    AP: { N: apRef },
  });
  for (const [k, v] of Object.entries(extra)) dict.set(PDFName.of(k), v instanceof Object && !Array.isArray(v) && v.constructor !== Object ? v : ctx.obj(v));
  dict.set(KEY, PDFHexString.fromText(JSON.stringify(a)));
  return { dict, apRef };
}

function roundRect(x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  const k = 0.5523 * r;
  return `${n(x + r)} ${n(y)} m ${n(x + w - r)} ${n(y)} l ${n(x + w - r + k)} ${n(y)} ${n(x + w)} ${n(y + r - k)} ${n(x + w)} ${n(y + r)} c ` +
    `${n(x + w)} ${n(y + h - r)} l ${n(x + w)} ${n(y + h - r + k)} ${n(x + w - r + k)} ${n(y + h)} ${n(x + w - r)} ${n(y + h)} c ` +
    `${n(x + r)} ${n(y + h)} l ${n(x + r - k)} ${n(y + h)} ${n(x)} ${n(y + h - r + k)} ${n(x)} ${n(y + h - r)} c ` +
    `${n(x)} ${n(y + r)} l ${n(x)} ${n(y + r - k)} ${n(x + r - k)} ${n(y)} ${n(x + r)} ${n(y)} c h`;
}
const encCache = new WeakMap();
function sanitize(font, text) {
  if (!encCache.has(font)) encCache.set(font, new Map());
  const cache = encCache.get(font);
  let s = '';
  for (const ch of text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"')) {
    if (!cache.has(ch)) { try { font.encodeText(ch); cache.set(ch, ch); } catch { cache.set(ch, '?'); } }
    s += cache.get(ch);
  }
  return s;
}
function dataUrlBytes(url) {
  const b64 = url.slice(url.indexOf(',') + 1);
  const bin = atob(b64);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
function pdfDate(d) {
  const p = (x) => String(x).padStart(2, '0');
  return `D:${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// ---------- texte des pages (recherche, surligneur aimanté, remplacement de texte)
export async function pageTextItems(pdfPage, rotation) {
  const vp = pdfPage.getViewport({ scale: 1, rotation });
  const tc = await pdfPage.getTextContent();
  const items = [];
  for (const it of tc.items) {
    if (!it.str || !it.transform) continue;
    const [a, b, c, d, e, f] = it.transform;
    const fh = Math.hypot(c, d) || Math.hypot(a, b);
    const ux = a / (Math.hypot(a, b) || 1), uy = b / (Math.hypot(a, b) || 1);
    const vx = -uy, vy = ux;
    const desc = fh * 0.22, asc = fh * 0.9;
    const o = [e - vx * desc, f - vy * desc];
    const pts = [
      o,
      [o[0] + ux * it.width, o[1] + uy * it.width],
      [o[0] + vx * (asc + desc), o[1] + vy * (asc + desc)],
      [o[0] + ux * it.width + vx * (asc + desc), o[1] + uy * it.width + vy * (asc + desc)],
    ].map((q) => vp.convertToViewportPoint(q[0], q[1]));
    const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
    const x = Math.min(...xs), y = Math.min(...ys);
    const w = Math.max(...xs) - x, h = Math.max(...ys) - y;
    // sens de lecture dans la vue
    const p0 = vp.convertToViewportPoint(e, f), p1 = vp.convertToViewportPoint(e + ux, f + uy);
    const horiz = Math.abs(p1[0] - p0[0]) >= Math.abs(p1[1] - p0[1]);
    const dir = horiz ? Math.sign(p1[0] - p0[0]) || 1 : Math.sign(p1[1] - p0[1]) || 1;
    items.push({ str: it.str, x, y, w, h, horiz, dir, size: fh, eol: it.hasEOL });
  }
  return items;
}
// rectangle du sous-texte [i0, i1) d'un item (approximation proportionnelle)
const mctx = document.createElement('canvas').getContext('2d');
mctx.font = '100px Arial, Helvetica, sans-serif';
const mw = (s) => mctx.measureText(s).width;
export function subRect(it, i0, i1) {
  const full = mw(it.str) || 1;
  const t0 = mw(it.str.slice(0, i0)) / full, t1 = mw(it.str.slice(0, i1)) / full;
  if (it.horiz) {
    const a = it.dir > 0 ? it.x + it.w * t0 : it.x + it.w * (1 - t1);
    return [a, it.y, it.w * (t1 - t0), it.h];
  }
  const a = it.dir > 0 ? it.y + it.h * t0 : it.y + it.h * (1 - t1);
  return [it.x, a, it.w, it.h * (t1 - t0)];
}
