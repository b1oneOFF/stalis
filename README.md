# Stalis

Application Windows pour annoter, signer et modifier des PDF.

## Lancer

```
npm start          # compile puis ouvre l'app
npm run dist       # crée l'installeur dans release/
```

Test de l'interface dans un navigateur : `node dev/serve.mjs` puis http://localhost:5178 (fausse API fichiers, `src/renderer/dev.html`).
Auto-test dans Electron : `STALIS_SMOKE=dev/smoke.js electron . fichier.pdf`.

## Organisation

- `src/main/` : processus Electron (fenêtre, fichiers, instance unique, récupération après plantage)
- `src/renderer/js/viewer.js` : caméra, zoom/pan (trackpad, tactile, stylet), rendu net à tous les zooms
- `src/renderer/js/tools.js` : outils (stylo, formes auto, gomme, sélection, texte, remplacement, tampons)
- `src/renderer/js/pdfio.js` : chargement (pdf.js) et export en annotations PDF standard (pdf-lib)
- `src/renderer/js/doc.js` : modèle du document, pages, historique illimité
- `src/renderer/js/app.js`, `ui.js`, `panels.js` : interface

Les annotations sont enregistrées comme de vraies annotations PDF (lisibles dans Acrobat, Edge, Chrome…)
et gardent une copie de leurs données (`/StalisData`) pour redevenir modifiables à la réouverture dans Stalis.
