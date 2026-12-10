# Suivi — Refonte UI/UX DysReader

## Objectif
Refonte complète UI/UX (header compact, footer + Aller à, panneau à onglets, bibliothèque FAB, modals) + ergonomie (session, TTS). Vérification Playwright obligatoire.

## Fait
- Fix 404 assets : `dysreader.png` et `Le-Petit-Prince.epub` pointent vers `./public/...` (ils y étaient déjà), favicon → PNG du logo. Plus aucune erreur console/réseau au chargement ; le Petit Prince s'auto-importe avec sa couverture.
- Phases 1→6 toutes cochées dans TODO.md.
- Dernier commit poussé : `faa6e81` (bibliothèque pleine largeur + FAB + drag&drop + Échap ferme panneaux) sur `origin/dev`.
- Vérifications Playwright (scripts dans /mnt/God-Games/opencode-tmp) :
  - Bibliothèque desktop + mobile : FAB visible (56px, bas droite), ouvre le sélecteur, étagère pleine largeur (fix `margin: 0 auto` supprimé sur `.library-main`), 0 débordement horizontal mobile.
  - Panneau unifié : onglets settings/toc/tts basculent correctement, classe `.active` + style bleu vérifiés en computed style, Échap ferme le panneau (ajout dans ui.js).
  - Modal "Aller à" mobile : centré (231×289 @390px), fond sombre rgb(30,41,59), texte lisible, s'ouvre via `#btnGoTo`.
  - Header mobile : icônes compactes OK.
- Capture "lecteur mobile vide" = course avec le timer auto-hide 6 s des menus (comportement attendu, pas un bug).

## Bloqué
- (rien)

## Prochaine action
- Aucune : mission terminée. Serveur de test http://localhost:8080 à tuer (pas d'orphelins).

## Fichiers touchés (dernier lot)
- index.html, assets/styles.css, assets/js/library.js (phase 4)
- assets/js/ui.js (Échap → hideAllPanels/hideMenus)
- TODO.md (coche phases 4 et 6)

## Commandes exécutées
- Tests : `node test-library.mjs`, `test-panel.mjs`, `test-mobile.mjs`, `test-gotomodal.mjs`, `debug-tabs.mjs` (depuis /mnt/God-Games/opencode-tmp)
- Git : commit `faa6e81` + push origin dev