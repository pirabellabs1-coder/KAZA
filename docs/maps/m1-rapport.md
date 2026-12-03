# Kaabo Maps — lot M1 (Document 1, Maps)

Date : 03/12/2026. Aucun service payant ajouté.

## Audit de l'existant

Déjà en place avant M1 :
- carte MapLibre GL avec fond OpenFreeMap (`src/components/maps/map-core.ts`), regroupement des
  annonces, marqueurs de prix, « Rechercher dans cette zone » ;
- position publique approximative (120 à 350 m) sauf accord du propriétaire ;
- lieux proches issus d'OpenStreetMap via Overpass, mis en cache avec source et date
  (`property_nearby`), distances à vol d'oiseau.

Problèmes trouvés et corrigés :

| Problème | Risque | Correction |
|---|---|---|
| Le décalage « public » était dérivé de l'identifiant (sha256 sans secret, code public) | N'importe qui pouvait recalculer la vraie position à ~6 m près | Décalage **tiré au hasard** une fois par annonce et stocké en base, jamais renvoyé (00087) |
| Le filtre de zone (`bbox`) portait sur la position exacte | Encadrer la vraie position en déplaçant la carte | Colonne générée `public_location` ; tous les filtres et affichages l'utilisent |
| Recherche texte (`q`, `city`) sur l'adresse saisie | Reconstituer l'adresse lettre par lettre (oracle) | L'adresse n'est cherchée que si elle est publique |
| Adresse saisie affichée en repli (annonces sans zone), page agence, comparateur, visites en attente | Adresse privée visible par tous | Libellé « Adresse communiquée par le propriétaire » ; visites : adresse seulement une fois confirmée |
| API v1 et webhook `property.created` | Adresse envoyée aux partenaires | `publicAddress(…, { strict: true })` ; l'API accepte `city` et `neighborhood` |
| Population, ambiance et tags de quartier sans source | Information non vérifiable | Retirés de l'affichage |

**Limite à connaître :** les positions publiques affichées AVANT ce lot restent inversibles
avec l'ancien calcul (présent dans l'historique git public). Le nouveau décalage ne protège
pas rétroactivement une position déjà publiée ou indexée. En production, 2 annonces sont
concernées : à signaler aux propriétaires si la position est sensible.

## Ce que M1 ajoute

- **Recherche autour d'un point** : `near=lat,lng` (arrondi à ~100 m) et `radius`
  (1, 2, 5, 10 ou 20 km ; 5 par défaut). Critère enregistrable dans les alertes. Rayon
  mesuré depuis la position publique (pré-filtre indexé puis `ST_DWithin`). Rayon et zone
  visible ne se cumulent pas.
- **Carte** : cercle du rayon, « Autour du centre », « Autour de moi » (géolocalisation
  du navigateur, arrondie avant d'entrer dans l'URL, jamais stockée sauf si l'utilisateur
  enregistre la recherche), choix du rayon, « Retirer le rayon ».
- **Fiche annonce** : lien « Préparer l'itinéraire sur OpenStreetMap » vers la position
  publique. Kaabo n'affiche aucun temps de trajet.

## Position publique en base (migration 00087)

- `public_offset_bearing`, `public_offset_m` : décalage aléatoire, PRIVÉ.
- `kaabo_public_point(location, exact, accuracy, bearing, dist)` : exacte (arrondie à
  5 décimales) si autorisée, NULL pour une position « ville », sinon décalée et arrondie à
  4 décimales. `search_path` figé (restauration `pg_dump` sûre).
- `public_location` : colonne générée, index GiST. L'application la lit
  (`PUBLIC_POINT_SQL`) et ne calcule plus rien.
- Les lieux proches sont marqués `STALE` et relevés à nouveau autour de la nouvelle position.

## Tests

- `tests/geo/public-location-sql.test.ts` (14) : décalages aléatoires, distincts, stables,
  non dérivables de l'identifiant ; arrondi exact ; `search_path` vide ; aucune fuite par
  la zone ni le rayon ; recherche texte sans oracle ; paramètres ; adresse.
- `tests/e2e/maps-m1.mjs` (17) : rayon, menu synchronisé, retrait, autour du centre,
  autour de moi, géolocalisation refusée, itinéraire, absence de la vraie position et de
  l'adresse, mobile 375 px.

## À vérifier ou reporté

- **Conditions d'OpenFreeMap** : gratuit sans clé, sans engagement de disponibilité.
- **Zone dessinée** (polygone) : reportée.
- **Référentiel des quartiers** : `src/lib/geo/locations.ts` est codé en dur (`priceTier`,
  tags, population sans source). Affichage retiré ; à remplacer par un référentiel sourcé.
- **Webhook `property.created`** : envoyé à tous les partenaires dès la création, avant
  modération (antérieur à M1). À n'émettre qu'à la publication.
- **API v1** : `address` vaut désormais « quartier, ville » (ou vide) sauf accord du
  propriétaire ; à annoncer aux partenaires.
