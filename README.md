# Stalis

**Annoter, signer et modifier ses PDF sous Windows, pensé pour le trackpad.**

![Stalis : une page de cours annotée](docs/apercu.png)

Tout se passe sur ton PC : aucun fichier n'est envoyé en ligne. Les annotations sont enregistrées comme de vraies annotations PDF, lisibles dans Acrobat, Edge, Chrome ou n'importe quel lecteur, et redeviennent modifiables quand tu rouvres le fichier dans Stalis.

## Fonctions

| | |
|---|---|
| **Écrire** | Stylos favoris (couleur, épaisseur, opacité, pression) · surligneur qui se cale sur les mots · gomme |
| **Formes** | Rectangle, ellipse, ligne, flèche, polygone · contour, fond, pointillés · **formes auto** : un cercle tracé à main levée devient parfait si tu gardes le trait immobile |
| **Texte** | Zones de texte · notes (post-it) · **remplacer du texte** : un clic sur une ligne la masque et la réécrit, prête à modifier |
| **Remplir et signer** | Champs de formulaire du PDF · coches ✓ ✗ · tampons (APPROUVÉ, date…) · signature dessinée et mémorisée · images |
| **Pages** | Miniatures · réordonner en glissant · pivoter, dupliquer, supprimer · pages blanches, lignées, quadrillées · fusionner un autre PDF |
| **Confort** | Onglets · recherche Ctrl+F (sans tenir compte des accents) · annulation illimitée · sauvegarde auto et récupération après plantage · mode nuit des pages · export aplati |

## Trackpad, souris, stylet

- **Deux doigts** pour se déplacer, **pincer** pour zoomer sous les doigts, **cliquer-glisser** pour dessiner.
- Les pages restent nettes à tous les niveaux de zoom (jusqu'à 1000 %).
- **Stylet** : épaisseur selon la pression, gomme au bouton du stylet.
- **Écran tactile** : un doigt pour défiler, deux pour zoomer (le dessin au doigt s'active dans le menu ⋯).
- **Espace** maintenu ou clic molette pour se déplacer avec n'importe quel outil.

## Raccourcis

| Touche | Action | Touche | Action |
|---|---|---|---|
| `V` | Sélection | `T` | Texte |
| `1`…`9` | Stylos favoris | `W` | Remplacer du texte |
| `P` / `H` | Stylo / surligneur | `N` | Note |
| `E` | Gomme | `K` | Coches et tampons |
| `R` `O` `L` `A` `G` | Formes | `S` / `I` | Signature / image |
| `Ctrl+Z` / `Ctrl+Y` | Annuler / rétablir | `Ctrl+S` | Enregistrer |
| `Ctrl+D` | Dupliquer | `Alt` + glisser | Dupliquer en déplaçant |
| `Ctrl+F` | Rechercher | `Ctrl+1` / `Ctrl+2` | Pleine largeur / page entière |

La touche `?` dans l'app affiche la liste complète.

## Installer

Lance `release/Stalis Setup x.y.z.exe` (à générer avec `npm run dist`, voir plus bas). L'installeur crée un raccourci sur le bureau et ajoute Stalis dans « Ouvrir avec » pour les fichiers PDF. Pour en faire ton lecteur par défaut : Paramètres Windows → Applications → Applications par défaut.

L'installeur n'est pas signé : au premier lancement, Windows SmartScreen peut afficher un avertissement (« Informations complémentaires » → « Exécuter quand même »).

## Développement

```powershell
npm install
npm start        # compile l'interface et ouvre l'app
npm run dist     # crée l'installeur dans release/
```

- **Tester l'interface dans un navigateur** : `node dev/serve.mjs` puis http://localhost:5178 (`src/renderer/dev.html` simule l'accès aux fichiers).
- **Auto-test dans Electron** : `$env:STALIS_SMOKE='dev/smoke.js'; npx electron . fichier.pdf` (ouvre, annote, enregistre puis relit le PDF).
- **Capture du README** : `$env:STALIS_SMOKE='dev/shot.js'; $env:STALIS_SHOT='docs/apercu.png'; npx electron . fichier.pdf`.

### Organisation du code

| Fichier | Rôle |
|---|---|
| `src/main/main.js` | Fenêtre Electron, ouverture et écriture des fichiers, instance unique, récupération après plantage |
| `src/renderer/js/viewer.js` | Zoom et défilement (trackpad, tactile, stylet), rendu des pages net à tout zoom |
| `src/renderer/js/tools.js` | Outils : stylo, gomme, formes, sélection, texte, remplacement, tampons |
| `src/renderer/js/recognize.js` | Reconnaissance des formes dessinées à main levée |
| `src/renderer/js/pdfio.js` | Lecture (pdf.js) et export en annotations PDF standard (pdf-lib) |
| `src/renderer/js/doc.js` | Document : pages, annotations, historique d'annulation |
| `src/renderer/js/app.js`, `ui.js`, `panels.js` | Interface : onglets, barres d'outils, panneau des pages, recherche |

Chaque annotation garde une copie de ses données dans le PDF (clé `/StalisData`, et `/VegaData` pour les fichiers de l'ancienne version) : c'est ce qui permet de la retrouver modifiable à la réouverture.

Construit avec [Electron](https://www.electronjs.org/), [pdf.js](https://mozilla.github.io/pdf.js/), [pdf-lib](https://pdf-lib.js.org/) et [perfect-freehand](https://github.com/steveruizok/perfect-freehand).
