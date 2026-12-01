import * as esbuild from 'esbuild';
import fs from 'fs';

const out = 'src/renderer/dist';
fs.mkdirSync(out, { recursive: true });
await esbuild.build({
  entryPoints: ['src/renderer/js/app.js'],
  bundle: true,
  format: 'esm',
  target: 'chrome130',
  outfile: `${out}/app.js`,
  sourcemap: true,
  logLevel: 'warning',
});
const pdfjs = 'node_modules/pdfjs-dist';
fs.copyFileSync(`${pdfjs}/build/pdf.worker.min.mjs`, `${out}/pdf.worker.min.mjs`);
fs.copyFileSync(`${pdfjs}/web/pdf_viewer.css`, `${out}/pdf_viewer.css`);
for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  if (fs.existsSync(`${pdfjs}/${dir}`)) fs.cpSync(`${pdfjs}/${dir}`, `${out}/${dir}`, { recursive: true });
}
console.log('build ok');
