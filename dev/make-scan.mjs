// Fabrique un PDF « scanné » (une image, aucun texte) pour tester l'OCR : node dev/make-scan.mjs image.jpg sortie.pdf
import { PDFDocument } from 'pdf-lib';
import fs from 'fs';

const [img, out] = process.argv.slice(2);
const doc = await PDFDocument.create();
const jpg = await doc.embedJpg(fs.readFileSync(img));
const page = doc.addPage([595.28, 841.89]);
page.drawImage(jpg, { x: 0, y: 0, width: 595.28, height: 841.89 });
fs.writeFileSync(out, await doc.save());
console.log('scan ok');
