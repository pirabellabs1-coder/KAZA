# Lot 2 — C5 : import CSV d'annonces — rapport

État au 03/12/2026 : implémenté et testé. Références : plan de phase B § C5 et Document 1. Guide utilisateur : `docs/import-annonces.md`.

## 1. État initial constaté

Il n'existait aucun import en masse : chaque annonce se créait une à une par le formulaire. Une agence avec un portefeuille de 50 biens devait donc remplir 50 fois le formulaire.

## 2. Livré

- **Migration 00085** :
  - colonne `properties.import_ref`, avec un index unique (`owner_id`, `import_ref`) quand elle est renseignée ;
  - table `listing_imports`, qui trace chaque import : fichier, empreinte sha256, statut, compteurs, erreurs.
  - RLS : chacun lit ses propres imports. Aucun rôle utilisateur ne peut écrire dans cette table.
- **Analyseur CSV** (`src/lib/import/csv.ts`) :
  - conforme à RFC 4180 : guillemets, retours à la ligne dans un champ ;
  - séparateur `;` ou `,` détecté automatiquement, BOM accepté ;
  - limites de 1 Mo et 500 lignes.
- **Validation** (`src/lib/import/listing-rows.ts`) :
  - les lignes passent par **le même schéma que le formulaire** (`createPropertySchema`) ;
  - les messages d'erreur sont rapportés au nom de la colonne ;
  - le type et l'offre sont saisis en français ; la ville est remise à son orthographe de référence.
- **Création** (`src/lib/import/service.ts`) :
  - les annonces sont **toujours** créées en `PENDING_REVIEW`, sans date de validation, au nom du compte connecté ;
  - elles passent ensuite par la modération de C4, analyse anti-fraude comprise ;
  - une ligne déjà présente (code `23505`, cas de deux imports simultanés) est comptée comme doublon, pas comme erreur.
- **Construction commune** (`src/lib/properties/payload.ts`) : la ligne `properties` est construite par le même code pour le formulaire (`createProperty`) et pour l'import.
- **Actions serveur** (`src/actions/listing-import.ts`) :
  - réservées aux comptes OWNER et AGENCY ;
  - fichier `.csv` d'au plus 1 Mo, contenu texte ;
  - la prévisualisation est obligatoire : à la confirmation, le fichier est analysé à nouveau et refusé si son empreinte diffère de celle prévisualisée par ce compte dans l'heure ;
  - **un seul import en cours par compte** : la place est réservée en base (ligne `RUNNING` avec un index unique) avant toute création, puis libérée dans tous les cas. Une réservation abandonnée depuis plus de 15 minutes est libérée ;
  - 30 analyses et 5 imports confirmés par heure au maximum ;
  - quota d'annonces du plan vérifié **après** la réservation ; si le quota ne peut pas être lu, l'import est refusé. Aucun changement de quota ni de prix.
  - nombres entiers (prix, chambres, salles de bain) : espaces, points ou virgules acceptés seulement comme séparateurs de milliers. « 150.000 » vaut 150 000, jamais 150 ; « 150,50 » est refusé ;
  - fichier en Windows-1252 (export Excel par défaut) refusé avec la consigne « CSV UTF-8 », au lieu d'accents corrompus en silence.
- **Interface** :
  - page `/owner/properties/import` : analyse, prévisualisation avec compteurs et motifs par ligne, confirmation, rapport CSV téléchargeable (formules neutralisées) ;
  - modèle `public/modeles/kaabo-import-annonces.csv` ;
  - boutons « Importer (CSV) » dans « Mes annonces » et dans le portefeuille agence.

## 3. Tests

| Suite | Résultat |
|---|---|
| `tests/import/csv.test.ts` : séparateurs, guillemets, BOM, limites, numéros de ligne, modèle fourni, erreurs par colonne, colonnes interdites ignorées, séparateurs de milliers, neutralisation des formules | 11/11 |
| `tests/import/service.test.ts` (base locale) : analyse sans création, création en attente, réimport, doublon concurrent, références par compte, colonnes manquantes, RLS de `listing_imports`, réservations simultanées, réservation abandonnée, prévisualisation exigée | 10/10 |
| `tests/e2e/listing-import.mjs` : bouton, modèle, prévisualisation, motif, rien créé à l'analyse, création en attente, traçabilité, réimport, quota du plan gratuit, mobile 375 px, locataire refusé | 11/11 |

## 4. Relecture indépendante

Aucun défaut bloquant. Quatre défauts majeurs ont été corrigés (voir § 2) :
- limite horaire contournable par des confirmations simultanées ;
- quota dépassable en concurrence, ou si sa lecture échouait ;
- contrôle d'empreinte facultatif ;
- prix « 150.000 » lu comme 150.

Mineurs corrigés : encodage Windows-1252, limite sur les analyses, journal des échecs d'insertion, numéros de ligne.

Mineur laissé en l'état, par choix : l'import n'émet ni l'événement d'analytique ni le webhook `property.created`. Les annonces importées sont en attente de modération, pas publiées.

## 5. Points à valider par le fondateur

- **Quota du plan gratuit (3 annonces)** : il limite fortement l'import pour un compte sans abonnement. C'est voulu ici, puisque le Document 2 n'est pas validé, mais le quota mérite d'être revu avec la tarification.
- **Photos** : l'import ne les prend pas en charge. Il faut les ajouter depuis chaque fiche. Un import de photos par URL ou par archive ZIP pourrait venir plus tard.
- **Mise à jour par réimport** : un réimport ne met pas à jour une annonce existante, il la signale seulement comme doublon. C'est le choix le plus sûr : aucune annonce publiée n'est modifiée sans passer par la modération.
