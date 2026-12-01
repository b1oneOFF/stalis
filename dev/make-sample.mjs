// Génère un PDF d'exemple (texte + champ de formulaire) pour les tests
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import fs from 'fs';
const doc = await PDFDocument.create();
const font = await doc.embedFont(StandardFonts.Helvetica);
const bold = await doc.embedFont(StandardFonts.HelveticaBold);
const form = doc.getForm();
for (let n = 0; n < 3; n++) {
  const page = doc.addPage([595.28, 841.89]);
  page.drawText(`Chapitre ${n + 1} — Les étoiles`, { x: 60, y: 770, size: 22, font: bold, color: rgb(0.1, 0.1, 0.2) });
  const lines = [
    'Vega est une étoile de la constellation de la Lyre, la cinquième plus brillante du ciel.',
    'Elle se trouve à environ vingt-cinq années-lumière du Soleil et tourne très vite sur elle-même.',
    'Les astronomes l’utilisent depuis longtemps comme référence pour calibrer la luminosité.',
    'Dans environ douze mille ans, Vega deviendra l’étoile polaire à cause de la précession.',
    'Son disque de poussière laisse penser que des planètes pourraient s’y former.',
  ];
  lines.forEach((t, i) => page.drawText(t, { x: 60, y: 720 - i * 22, size: 12, font }));
  page.drawRectangle({ x: 60, y: 420, width: 475, height: 120, color: rgb(0.93, 0.95, 1) });
  page.drawText('Encadré : la magnitude apparente de Vega vaut environ 0,03.', { x: 75, y: 490, size: 12, font });
  if (n === 0) {
    page.drawText('Nom :', { x: 60, y: 360, size: 12, font });
    const f = form.createTextField('nom');
    f.addToPage(page, { x: 110, y: 352, width: 220, height: 22 });
    page.drawText('Accepte :', { x: 60, y: 320, size: 12, font });
    const c = form.createCheckBox('ok');
    c.addToPage(page, { x: 125, y: 315, width: 16, height: 16 });
  }
  page.drawText(`Page ${n + 1}`, { x: 280, y: 40, size: 10, font, color: rgb(0.5, 0.5, 0.5) });
}
fs.writeFileSync('src/renderer/sample.pdf', await doc.save());
console.log('sample ok');
