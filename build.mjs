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

// OCR (Tesseract) : worker, moteurs WebAssembly LSTM et langues
fs.mkdirSync(`${out}/ocr/core`, { recursive: true });
fs.mkdirSync(`${out}/ocr/lang`, { recursive: true });
fs.copyFileSync('node_modules/tesseract.js/dist/worker.min.js', `${out}/ocr/worker.min.js`);
for (const f of ['tesseract-core-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js', 'tesseract-core-relaxedsimd-lstm.wasm.js']) {
  fs.copyFileSync(`node_modules/tesseract.js-core/${f}`, `${out}/ocr/core/${f}`);
}
for (const l of ['fra', 'eng']) {
  fs.copyFileSync(`node_modules/@tesseract.js-data/${l}/4.0.0_best_int/${l}.traineddata.gz`, `${out}/ocr/lang/${l}.traineddata.gz`);
}
console.log('build ok');
