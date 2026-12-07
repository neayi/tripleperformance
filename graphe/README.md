# La carte de l'agroécologie

Visualisation interactive des pages du wiki Triple Performance (FR), servie sur graphe.tripleperformance.fr.

- `build/build-graph.mjs` lit la base MediaWiki/SMW et produit `public/data/graph.json` (positions, univers, arêtes)
  et `details.json` (descriptions, images). Les réglages sont en tête du fichier : familles de types de pages, calques
  de relations et leur poids dans la mise en page. Les relations issues de l'import GECO (Evoque, Favorise…) sont
  ignorées.
- `server.mjs` sert `public/`, lance la construction au démarrage si aucun graphe n'existe, puis chaque nuit à
  `GRAPH_REBUILD_HOUR` (4 h par défaut). Les positions de la veille servent de point de départ : la carte reste stable.
- `src/` : la page (sigma.js + graphology), compilée avec esbuild dans `public/dist/`.

Développement :

```
docker compose up -d --build graphe          # https://graphe.dev.tripleperformance.fr — à relancer après toute modification de src/, public/ ou server.mjs (le code est copié dans l'image)
docker compose exec graphe node build/build-graph.mjs   # forcer une reconstruction
```

Variables utiles pour régler la mise en page sans toucher au code : `LOUVAIN_RESOLUTION` (0.8),
`INTER_COMMUNITY_FACTOR` (0.08), `FA2_ITERATIONS` (1500), `FA2_SETTINGS` et `LAYER_WEIGHTS` (JSON).
Pour repartir d'une mise en page vierge, supprimer `graph.json` du volume `graphe_data`.

Image de partage (`public/og-image.png`, 1200×630, référencée par les balises Open Graph) : c'est une capture de la
page en mode `?og` (carte seule et titre). Pour la refaire après une évolution notable de la carte :

```
google-chrome --headless=new --hide-scrollbars --window-size=1200,630 --virtual-time-budget=9000 \
  --ignore-certificate-errors --screenshot=public/og-image.png "https://graphe.dev.tripleperformance.fr/?og"
```
