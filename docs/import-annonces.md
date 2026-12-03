# Importer des annonces par fichier CSV

Pour les comptes **propriétaire** et **agence**. Accès : « Mes annonces » (ou « Portefeuille » pour une agence), bouton **Importer (CSV)**, adresse `/owner/properties/import`.

## Déroulement

1. Téléchargez le modèle `kaabo-import-annonces.csv` depuis la page d'import et remplissez-le, avec Excel, LibreOffice ou Google Sheets.
2. Enregistrez-le au format **CSV UTF-8**. Dans Excel : « Enregistrer sous », puis « CSV UTF-8 ». Le séparateur peut être « ; » ou « , ».
3. Choisissez le fichier, puis cliquez sur **Analyser le fichier**. **Rien n'est créé à cette étape.** La page affiche, ligne par ligne :
   - les lignes valides ;
   - les lignes invalides, avec le motif et le nom de la colonne ;
   - les doublons.
4. Cliquez sur **Créer N annonce(s)**.
   - Les annonces sont créées **en attente de modération**. Elles ne sont jamais publiées directement.
   - Une fois l'annonce validée, ajoutez les photos depuis sa fiche.
5. Téléchargez le rapport si besoin. Il contient la liste des lignes et leur résultat, au format CSV.

## Colonnes

| Colonne | Obligatoire | Format |
|---|---|---|
| reference_externe | oui | Votre référence unique (lettres, chiffres, `- _ /`), 64 caractères maximum. |
| titre | oui | 5 à 255 caractères |
| description | oui | 20 à 5 000 caractères |
| offre | oui | `location` ou `vente` |
| type | oui | `appartement`, `maison`, `studio`, `villa`, `chambre`, `colocation`, `bureau`, `commerce` ou `terrain` |
| prix | oui | Montant en FCFA, nombre entier. Espaces, points ou virgules acceptés seulement entre les milliers (`150 000`, `150.000`). |
| pays | non | Code pays à 2 lettres, `BJ` par défaut |
| ville, quartier | non | Texte |
| adresse | oui | 5 à 255 caractères. L'adresse reste privée par défaut. |
| chambres | oui | Entier de 0 à 20 |
| salles_de_bain | oui | Entier de 0 à 10 |
| surface_m2 | oui | 1 à 10 000 |
| equipements | non | Liste séparée par « \| » |
| latitude, longitude | non | Décimaux. Les deux colonnes ensemble, ou aucune. |

Toute autre colonne est ignorée. Aucune colonne ne permet de choisir le statut, la date de validation ou le propriétaire de l'annonce.

## Règles

- **Doublons** : une `reference_externe` déjà importée par votre compte n'est jamais recréée. Vous pouvez donc réimporter le même fichier sans risque. Deux lignes du même fichier qui portent la même référence comptent aussi comme doublons. Les références sont propres à chaque compte.
- **Limites** :
  - fichier de 1 Mo et 500 lignes au maximum ;
  - 30 analyses et 5 imports confirmés par heure ;
  - un seul import à la fois par compte.
- **Quota du plan** : l'import respecte le nombre d'annonces autorisé par votre abonnement. Si le fichier dépasse ce quota, rien n'est créé et un message l'indique.
- **Fichier modifié entre l'analyse et la confirmation** : l'import est refusé. Relancez l'analyse.
- **Rapport** : les cellules qui commencent par `=`, `+`, `-` ou `@` sont neutralisées, ce qui protège le tableur qui ouvre le rapport.
- **Traçabilité** : chaque import est enregistré dans la table `listing_imports` (nom du fichier, empreinte, compteurs, erreurs). Chacun ne voit que les siens.
