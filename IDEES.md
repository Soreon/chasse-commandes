# Idées d'ajouts (à reprendre plus tard)

Liste mise de côté après la revue du 27/11/2026. Rien de tout cela n'est commencé.

## Jeu

- **Plusieurs joueurs humains sur le même écran.** Le moteur accepte déjà `isHuman` par joueur ;
  il reste l'écran de configuration (nom et type de chaque siège) et le passage de main entre joueurs.
- **Niveaux de difficulté pour l'IA** (facile / normal / difficile). Les poids de `js/engine/ai.js`
  sont regroupés en tête de fichier, c'est le point d'entrée.
- **Options de partie** : nombre de tours maximum, objectif libre, argent de départ.
- **Jeu en réseau entre amis.** Le moteur est déterministe (graine + liste de choix) : chaque
  client peut rejouer les mêmes actions.

## Interface

- **Écran de fin avec la courbe de fortune** de chaque joueur au fil des tours.
- **Raccourcis clavier** (Espace pour lancer, flèches pour la direction, Échap pour fermer).
- **Sons** (dé, achat, péage, victoire) avec un réglage de volume.
- **Règles complétées** : rachat forcé, vente forcée et faillite n'y figurent pas encore
  (la Tirelire et les événements de plateau y sont, en une ligne chacun).
- **Rejouer une partie** à partir de sa graine et de la liste des choix (le moteur le permet).

## Éditeur de plateaux

- Export / import d'un plateau en fichier JSON.
- Bouton « Tester ce plateau » qui lance une partie directement.
- Conserver le nom des zones à la sauvegarde (elles sont renommées « Zone A », « Zone B »…).
- Adapter l'éditeur au téléphone (le jeu l'est, l'éditeur pas encore).
- Plus de 6 zones, grilles non carrées, boutons Annuler / Rétablir visibles (Ctrl+Z / Ctrl+Y existent déjà).
- Choisir l'événement du plateau (champs `event` et `companions` de `boards.json`). Un plateau
  enregistré depuis l'éditeur n'en a pas : sa case Événement rapporte simplement des pièces.

## Identité du jeu

- Depuis le 09/12/2026, le vocabulaire est propre au jeu : cartes par famille et valeur (Foudre,
  Élan, Bouclier, Joker), pouvoirs, pièces, parcelles, Tirelire, événements (Montgolfière, Jour de
  marché, Pie voleuse, Fête du village, Bourrasque, Miel sauvage), compagnons (Bonne étoile, Chat noir).
- Reste calqué sur le jeu d'origine : le nom « Chasse-Commandes » (gardé pour l'instant ;
  « Archipéage » a été évoqué) et le tracé de sept plateaux (Secret, Royal, Vaisseau, Pot de miel,
  Crâne, Coupe, Clé), seulement renommés. À terme : des plateaux propres, créés avec l'éditeur.
- La Tirelire est encore dessinée comme un dé violet (vue 3D, minimap, étiquette) : lui donner
  une forme de tirelire.
