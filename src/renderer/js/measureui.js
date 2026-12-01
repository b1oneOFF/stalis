// Dialogues de l'échelle et de l'étalonnage des mesures
import { icon } from './icons.js';
import { modal, closeModal } from './ui.js';
import { UNITS, ratioScale, calibratedScale, scaleText, DEFAULT_SCALE } from './measure.js';

const unitSelect = (cur) => `<select class="sel" data-unit>${Object.entries(UNITS).map(([k, u]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${u.label === 'po' ? 'pouces' : u.label === 'pi' ? 'pieds' : u.label}</option>`).join('')}</select>`;
const allPagesBox = (n) => (n > 1 ? `<label class="pe-check"><input type="checkbox" data-all checked> Appliquer à toutes les pages (${n})</label>` : '');

export function scaleDialog(app) {
  const v = app.active?.viewer;
  if (!v) return;
  const page = v.doc.pages[v.currentPage];
  const cur = page.scale || DEFAULT_SCALE;
  const ratios = [1, 20, 50, 100, 200, 500, 1000];
  const curN = /^1:(\d+)$/.test(cur.label) ? +cur.label.slice(2) : null;
  const dlg = modal(`
    <h2>${icon('scale', 20)} Échelle de la page ${v.currentPage + 1}</h2>
    <div class="form">
      <p class="muted">Actuelle : <b>${scaleText(page.scale)}</b>. Les mesures déjà posées sont recalculées.</p>
      <div class="frow"><span>Échelle du plan</span><div class="ratios">${ratios.map((n) => `<button class="chip${curN === n ? ' on' : ''}" data-n="${n}">1:${n}</button>`).join('')}
        <span class="chip-custom">1:<input class="inp" data-custom inputmode="numeric" value="${curN && !ratios.includes(curN) ? curN : ''}" placeholder="…"></span></div></div>
      <div class="frow"><span>Unité</span>${unitSelect(cur.unit === 'mm' && cur.label === '1:1' ? 'm' : cur.unit)}</div>
      ${allPagesBox(v.doc.pages.length)}
      <div class="factions"><button class="btn ghost" data-cal>${icon('ruler', 16)} Étalonner sur une cote</button><span class="grow"></span><button class="btn ghost" data-close>Annuler</button><button class="btn" data-ok>Appliquer</button></div>
    </div>`, 'scale-modal');
  let N = curN || 100;
  dlg.addEventListener('click', (e) => {
    const c = e.target.closest('[data-n]');
    if (c) { N = +c.dataset.n; dlg.querySelectorAll('[data-n]').forEach((b) => b.classList.toggle('on', b === c)); dlg.querySelector('[data-custom]').value = ''; }
    if (e.target.closest('[data-close]')) closeModal();
    if (e.target.closest('[data-cal]')) { closeModal(); app.setTool('calibrate'); app.toast('Trace une ligne sur une cote connue du plan (Maj pour l’aligner).', { ms: 4000 }); }
    if (e.target.closest('[data-ok]')) {
      const custom = parseFloat(dlg.querySelector('[data-custom]').value.replace(',', '.'));
      const n = custom > 0 ? custom : N;
      const unit = dlg.querySelector('[data-unit]').value;
      const all = dlg.querySelector('[data-all]')?.checked;
      v.doc.setScale(all ? v.doc.pages.map((p) => p.id) : [page.id], n === 1 && unit === 'mm' ? DEFAULT_SCALE : ratioScale(n, unit));
      closeModal();
      app.refreshUI();
      app.flash(`Échelle 1:${n}`);
    }
  });
  dlg.querySelector('[data-custom]').addEventListener('input', () => dlg.querySelectorAll('[data-n]').forEach((b) => b.classList.remove('on')));
  dlg.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') dlg.querySelector('[data-ok]').click(); });
}

export function askCalibration(app, v, page, lenPt) {
  const unit0 = page.scale && page.scale.unit !== 'mm' ? page.scale.unit : 'm';
  const dlg = modal(`
    <h2>${icon('ruler', 20)} Étalonner l’échelle</h2>
    <div class="form">
      <p class="muted">Quelle est la vraie longueur de la ligne que tu viens de tracer ?</p>
      <div class="frow"><span>Longueur réelle</span><div class="hstack"><input class="inp" data-len inputmode="decimal" placeholder="ex. 5,40" style="width:120px">${unitSelect(unit0)}</div></div>
      ${allPagesBox(v.doc.pages.length)}
      <p class="err" hidden></p>
      <div class="factions"><button class="btn ghost" data-close>Annuler</button><button class="btn" data-ok>Étalonner</button></div>
    </div>`, 'scale-modal');
  const done = () => { v.clearOverlays(); };
  const inp = dlg.querySelector('[data-len]');
  setTimeout(() => inp.focus(), 0);
  dlg.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) { closeModal(); done(); }
    if (e.target.closest('[data-ok]')) {
      const real = parseFloat(inp.value.replace(',', '.').replace(/\s/g, ''));
      if (!(real > 0)) { const er = dlg.querySelector('.err'); er.hidden = false; er.textContent = 'Indique une longueur, par exemple 5,40.'; return; }
      const unit = dlg.querySelector('[data-unit]').value;
      const all = dlg.querySelector('[data-all]')?.checked;
      v.doc.setScale(all ? v.doc.pages.map((p) => p.id) : [page.id], calibratedScale(lenPt, real, unit));
      closeModal(); done();
      app.setTool('measure');
      app.flash('Échelle étalonnée');
    }
  });
  dlg.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') dlg.querySelector('[data-ok]').click(); if (e.key === 'Escape') { closeModal(); done(); } });
}
