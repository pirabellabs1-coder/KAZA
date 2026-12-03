# Lot 2 — Recherche et offre : phase B, plan final d'implémentation

Version 2 — 29 novembre 2026, intègre les décisions du fondateur sur la proposition de phase B. Aucun code modifié, aucune migration lancée, rien déployé.

Références : `docs/lot2/audit-phase-a.md` et le cahier des charges « Lot 2 — Phase B + Phase C » du 29/11/2026. Les noms ci-dessous ont été vérifiés sur le dépôt (branche `aws-migration`, commit `a3b0afd`) et sur le schéma réel de la base locale, alignée sur la production jusqu'à la migration 00079.

## 1. Décisions appliquées et point ouvert

| Sujet | Décision du fondateur | Traduction technique |
|---|---|---|
| Disponibilité | Option C | État « à confirmer » à 14 jours, déclassement dans la recherche, jamais de retrait à 14 jours. |
| Alertes | Interne + e-mail quotidien regroupé | Une tâche quotidienne, un e-mail par utilisateur et par jour au plus, préférence « alertes », désinscription. |
| Anti-fraude | Score visible en modération, confirmation explicite si « suspect » | Aucun rejet automatique ; blocage de la validation côté serveur tant que la confirmation manque. |
| Import CSV | Agences et propriétaires, sans photos, en attente de modération | Chemin de création normal, garde-fou de la base actif. |

**Décisions complémentaires du fondateur (29/11, sur la proposition de phase B)**

| Sujet | Décision | Effet sur le plan |
|---|---|---|
| Règle à 30 jours | Conservée | À 14 jours : « à confirmer » et déclassement ; à 30 jours : retrait automatique (« hors marché »), identifié comme « retiré faute de confirmation », réactivable par le propriétaire. Pas de réglage `LISTING_EXPIRY_ENABLED` : la règle reste dans le code, journalisée. |
| Badge public « à confirmer » | Non | État visible uniquement dans l'espace propriétaire/agence et dans l'administration. Aucune mention sur la fiche publique ni dans les résultats. |
| `/properties` | Redirection permanente vers `/search` | Un seul système de recherche. |
| Filtre étudiant | Retrait provisoire du paramètre | `targets=etudiant` retiré des liens ; aucune migration. |

## 2. Cartographie vérifiée

### Visibilité
- Page publique : `src/app/(main)/properties/[id]/page.tsx` (métadonnées l. 41, page l. 75) appelle `getPropertyById` (`src/lib/queries/properties.ts:171`) **sans aucun filtre de statut**. Reproduit : annonce en attente servie en 200 avec son titre.
- Même fonction utilisée par l'admin (`src/app/(admin)/admin/properties/[id]/page.tsx:65`) et le propriétaire (`src/app/(dashboard)/owner/properties/[id]/page.tsx:68`, `.../availability/page.tsx:22`) : ces usages doivent garder l'accès complet.
- Lecteurs publics filtrant sur `status = 'AVAILABLE'` seul (sans `approved_at`) : recherche (`src/lib/queries/property-search.ts:72`), `listPublicProperties` (`properties.ts:86`), statistiques (`src/lib/queries/geo-stats.ts:36`), plan du site (`src/app/sitemap.ts:84`), API v1 GET (`src/app/api/v1/properties/route.ts:109`), comparateur (`src/actions/compare.ts:71`), pages agence (`src/app/(main)/agences/[slug]/page.tsx:123`), statistiques plateforme (`properties.ts:256`).
- Écritures qui remettent une annonce « disponible » avec les droits d'administration, donc hors du garde-fou 00078 : `src/lib/rentals/end-leases.ts:96`, `src/actions/owner-rentals.ts:92`, `src/actions/agency-rentals.ts:130`, `src/actions/property-offers.ts:694`.
- Code mort : `src/lib/db/queries/properties.ts` (`searchProperties`, `getPropertyById` en double), non importé.

### Recherche
- `src/app/(main)/search/page.tsx` (1 903 lignes, composant serveur) : lecture des paramètres l. 340-430, formulaire latéral l. 860-1090, champs cachés en double l. 870-871, `q` supprimé si ville l. 411, types normalisés l. 186-189, équipements l. 254-267.
- `src/lib/queries/property-search.ts` : `buildWhere` (l. 71-122) partagé par liste, total et carte ; `orderBy` (l. 128-144) ; erreurs SQL converties en résultat vide (l. 285-288).
- Accueil : `src/components/property/property-search-bar.tsx` envoie `location` et `budget`, que `/search` ne lit pas.
- `/properties` : `src/app/(main)/properties/page.tsx`, 60 annonces, sans pagination.
- Schéma : `properties.bathrooms` rempli à 100 % (257/257), `square_meters` 100 %, `city`/`neighborhood`/`country_code` 97 % ; énumération `property_type` contient `SHARED_ROOM`.
- Équipements réellement enregistrés : « WiFi » (7) et « Sécurité » (4) cohabitent avec les libellés du filtre « Internet » et « Sécurité 24/7 », issus de l'assistant de création ; le formulaire de modification (`.../[id]/edit/edit-form.tsx:72-87`) utilise encore « WiFi » et « Gardien ».

### Recherches enregistrées et alertes
- Table `saved_searches` (migration 00027) : `criteria jsonb`, `is_alert`, `frequency`, `last_notified_at` (les deux derniers jamais utilisés). Accès limité au titulaire (RLS).
- Actions : `src/actions/saved-searches.ts` ; interface : `src/components/property/search-save-actions.tsx` (fausse promesse l. 41-43), `saved-search-list.tsx`, page `src/app/(dashboard)/tenant/saved/page.tsx`.
- Notifications : `notifyUser` (`src/lib/notifications/events.ts:87`), type `notification_type` (16 valeurs, aucune pour les alertes), préférences `users.notification_prefs` (jamais lues à l'envoi), e-mails `src/lib/notifications/resend.ts` (idempotence ajoutée au lot 1) et `email-template.ts`.
- Tâches planifiées : `/etc/cron.d/kaza` écrit par `infra/aws/server/deploy.sh:81-90`, routes `src/app/api/cron/*` protégées par `src/lib/cron/auth.ts` et non exposées par Caddy.

### Fraîcheur
- Colonnes `availability_confirmed_at`, `availability_reminded_at` (00076). Tâche `src/lib/listings/freshness.ts` (rappel 14 j, retrait 30 j), route `/api/cron/listing-freshness` à 7 h UTC, test `tests/listings-freshness.test.ts`.
- Confirmation : `confirmListingAvailability` (`src/actions/properties.ts:401`), menu `owner/properties/property-card-actions.tsx`.
- Défaut : `approveProperty` (`src/actions/admin.ts:163`) et le réaffichage admin ne remettent pas la date à zéro.

### Anti-fraude
- Moteur `src/lib/verification/run.ts` (score 0-100, verdict OK / A_VERIFIER / SUSPECT), table `listing_verifications` (00075, lisible par l'administration seule), panneau `src/app/(admin)/admin/properties/[id]/verification-panel.tsx`.
- Déclenchement : assistant de création, puis tâche `listing-enrich` (annonces en attente avec photo et jamais analysées).
- File de modération : `src/app/(admin)/admin/properties/page.tsx`, `properties-table.tsx`, `property-review-modal.tsx`, `property-mod-actions.tsx` ; validation `approveProperty` sans lecture du verdict.

### Import
- Aucun import de fichier, aucune bibliothèque CSV installée. API v1 POST : une annonce par appel, en attente de modération, sans ville ni quartier ni identifiant externe.
- Création normale : `createProperty` (`src/actions/properties.ts`), schéma `src/validators/property.ts` (pays obligatoire, adresse ≥ 5 caractères, coordonnées facultatives), garde-fou 00078 actif car exécuté avec le rôle utilisateur.

## 3. Solution technique par sous-lot

### C0 — Visibilité des fiches (P0, livré seul)

- Nouvelle règle unique dans `src/lib/listings/visibility.ts` :
  - `PUBLIC_LISTING_SQL` = `p.status = 'AVAILABLE' AND p.approved_at IS NOT NULL` (fragment SQL) ;
  - `isPubliclyVisible(row)` (même règle en TypeScript) ;
  - `canViewListing(row, viewer)` : public, ou propriétaire, ou administrateur. Pas de cas agence aujourd'hui (une agence publie sous son propre compte, donc couverte par « propriétaire »).
- `src/app/(main)/properties/[id]/page.tsx` : page et métadonnées appellent `notFound()` si `canViewListing` est faux. Réponse 404 identique à une annonce inexistante : ni titre, ni description, ni image de partage.
- Appliquer `approved_at IS NOT NULL` à tous les lecteurs publics listés en 2 (recherche, liste, statistiques, plan du site, API GET, comparateur, pages agence).
- Écritures de remise en ligne (fin de bail, annulation de réservation, location terminée par propriétaire ou agence) : ne passer à `AVAILABLE` que si `approved_at` est renseigné, sinon `PENDING_REVIEW`. Un même utilitaire `relistStatus(approvedAt)` évite de dupliquer la règle.
- Ceinture de sécurité en base (migration 00080) : un déclencheur `BEFORE UPDATE` sur `properties`, pour **tous** les rôles, qui remplace `AVAILABLE` par `PENDING_REVIEW` quand `approved_at` est nul. Il complète 00078 (qui ne vise que le rôle utilisateur) sans changer ses règles ; `approveProperty` reste compatible puisqu'il écrit les deux colonnes ensemble.
- Supprimer le code mort `src/lib/db/queries/properties.ts` après vérification qu'aucun import n'existe.

### C1 — Recherche, comptage, pagination

- **Paramètres** : une fonction `parseSearchParams()` (nouveau `src/lib/search/params.ts`), seule porte d'entrée. Elle accepte valeur simple ou multiple, garde la dernière valeur pour les champs simples, une liste pour les champs multiples, et intègre les alias de l'accueil (`location` → ville ou texte, `budget` → prix max) et de la page étudiante. Testée unitairement.
- **Formulaire latéral** : retirer les champs cachés `country` et `city` doublonnés ; ajouter en champs cachés `q`, `sort`, `view`, `perPage`, `bbox` ; transformer les pastilles de chambres en champ de formulaire ; pré-cocher types, équipements, quartiers et chambres depuis l'URL.
- **Texte + ville** : `q` combiné à la ville (ET), plus jamais ignoré.
- **Types multiples** : `property_type = ANY($::property_type[])` (OU entre types, ET avec le reste). Ajouter « Colocation » (`SHARED_ROOM`) et « Chambre » (`ROOM`) à l'interface ; `type=colocation` devient un alias de `SHARED_ROOM`.
- **Bornes** : si min > max (prix ou surface), pas de requête ; message « Le minimum dépasse le maximum », avec lien pour inverser.
- **Prix** : libellé « Loyer mensuel », « Prix de vente » ou « Prix » selon le type d'offre. Tri par prix sans type d'offre choisi : location d'abord, puis vente, chacune triée par prix (règle documentée dans le code et l'interface).
- **Chambres** : libellés « 1+ », « 2+ »… ; ajout d'un filtre salles de bain (« 1+ » à « 3+ »), les données étant présentes à 100 %.
- **Équipements** : table de synonymes en code (`Internet` ⇔ `WiFi`, `Sécurité 24/7` ⇔ `Sécurité` ⇔ `Gardien`). Le filtre cherche l'un des synonymes ; le formulaire de modification adopte les libellés de l'assistant pour les nouvelles saisies. Aucune donnée existante réécrite.
- **« Récentes »** : basée sur `approved_at` (date de mise en ligne effective).
- **Étudiant** (décidé) : retrait du paramètre `targets=etudiant` des liens de `src/app/(main)/student-living/page.tsx` ; les liens gardent leurs autres critères (texte, prix). `parseSearchParams()` ignore le paramètre s'il arrive d'un ancien lien. Aucune migration.
- **Erreurs** : `searchPublicProperties` renvoie `{ ok: false }` en cas d'erreur SQL, journalisée ; la page affiche « La recherche est momentanément indisponible », distinct de l'état vide.
- **Compteurs annexes** : `geo-stats.ts` réécrit en une requête `GROUP BY country_code, city` avec la même règle de visibilité, au lieu de charger toutes les annonces.
- **`/properties`** (décidé) : redirection permanente (308) vers `/search`, en conservant les paramètres éventuels. Les fiches `/properties/<id>` et `/properties/compare` ne sont pas concernées. Les pages ville gardent leur sélection de 12 annonces mais passent par la requête de recherche (même total).
- **Carte** : conserver `bbox` lors des changements de filtres ; texte « N sans position précise » corrigé quand la limite de 500 marqueurs est atteinte.

### C2 — Recherches enregistrées et alertes

- **Critères canoniques** : `canonicalCriteria()` trie les clés, retire les vides, normalise les listes (triées, uniques) et enregistre les **identifiants** (pays, ville, quartier) et tous les filtres de C1. Une colonne `criteria_hash` (sha256 du JSON canonique) avec index unique `(user_id, criteria_hash)` empêche les doublons, y compris en cas de double clic.
- **Relance** : l'URL est reconstruite par la même fonction que la recherche (aller-retour testé).
- **Préférence** : clé `alerts` dans `users.notification_prefs` (aucune migration de colonne), affichée dans les préférences de notification, distincte du marketing. Valeur par défaut : activée pour les recherches où l'utilisateur a cliqué « Créer une alerte » (consentement explicite).
- **Correspondances** : table `saved_search_matches (saved_search_id, property_id, matched_at, digest_sent_at, attempts, last_error)`, clé unique `(saved_search_id, property_id)`.
- **Tâche quotidienne** `/api/cron/search-alerts` :
  1. pour chaque recherche avec alerte, chercher les annonces publiques (règle C0) **validées depuis la dernière exécution**, avec exactement `buildWhere` (aucune seconde logique de filtre) ;
  2. insérer les correspondances (`ON CONFLICT DO NOTHING`) ;
  3. pour chaque utilisateur dont la préférence `alerts` est active : une notification interne et un e-mail regroupant ses correspondances non envoyées (au plus 20 annonces listées, lien vers le reste) ;
  4. marquer `digest_sent_at` seulement après succès ; un échec garde la correspondance pour la prochaine exécution (avec la clé d'idempotence Resend, un nouvel essai ne double pas l'e-mail) ;
  5. avant l'envoi, revérifier que l'annonce est toujours publique.
- **Horaire** : 7 h 30 UTC, soit 8 h 30 à Cotonou (UTC+1, sans heure d'été) ; fenêtre « validées depuis la dernière exécution réussie », enregistrée par recherche (`last_notified_at`, déjà présent).
- **Contenu de l'e-mail** : titre, ville, quartier, prix, lien vers la fiche publique. Jamais d'adresse exacte ni de coordonnées.
- **Désinscription** : lien signé (HMAC sur l'identifiant de l'utilisateur, nouveau secret `ALERTS_UNSUBSCRIBE_SECRET` dans SSM) vers `/alertes/desinscription`. La page demande une confirmation par bouton (les antivirus de messagerie qui ouvrent les liens ne désinscrivent pas l'utilisateur à sa place), puis désactive `alerts` immédiatement. En-têtes `List-Unsubscribe` et `List-Unsubscribe-Post` pour la désinscription en un clic des messageries.
- **Message trompeur** : remplacé dès C2 par « Alerte créée : vous recevrez un récapitulatif quotidien des nouvelles annonces correspondantes ». Tant que C2 n'est pas déployé, C1 remplace provisoirement le texte par « Recherche enregistrée ».
- **Type de notification** : réutiliser `system` avec `metadata.kind = 'search_alert'` pour éviter une modification d'énumération non réversible.

### C3 — Fraîcheur et déclassement

- **État « à confirmer »** : dérivé de la date (`availability_confirmed_at < now() - 14 jours`), sans colonne d'état stockée qui pourrait diverger. Exposé par une seule fonction SQL et TypeScript.
- **Historique** : table append-only `listing_availability_events (property_id, actor_id, event, occurred_at, source)`, événements `CONFIRMED`, `REMINDED`, `RESET_ON_APPROVAL`, `EXPIRED`. Aucun droit de modification ni suppression pour le rôle utilisateur ; lecture par le propriétaire de l'annonce et l'administration.
- **Déclassement** :
  - tri « Pertinence » : annonces mises en avant, puis confirmées avant « à confirmer », puis date de confirmation, puis date de mise en ligne ;
  - tris explicites (prix, surface, récentes) : le critère demandé reste prioritaire ; « confirmée avant à confirmer » ne départage que les égalités.
- **Affichage** (décidé) : pastille « À confirmer » et bouton « Confirmer la disponibilité » dans l'espace propriétaire et agence ; colonne dans la file de modération. **Aucun badge public** : ni sur la fiche, ni dans les résultats, ni dans l'API publique.
- **Validation** : `approveProperty` et le réaffichage admin remettent `availability_confirmed_at` à maintenant, effacent le rappel et journalisent `RESET_ON_APPROVAL`.
- **Tâche quotidienne** : horloge injectable (`now` en paramètre) pour les tests. Retrait à 30 jours **conservé** (décidé) : même seuil et même statut qu'aujourd'hui, désormais journalisé `EXPIRED`. L'espace propriétaire l'affiche « Retirée faute de confirmation » avec un bouton « Remettre en ligne » (action existante `setPropertyStatus`, qui remet aussi la date de confirmation à zéro). L'e-mail de retrait existant est conservé.

### C4 — Anti-fraude et modération

- **File de modération** : colonnes score et verdict (dernière analyse par annonce), filtre « suspectes », résumé des motifs dans la fenêtre de revue. Données lues côté serveur par l'administration seule.
- **Validation d'une annonce « suspecte »** : `approveProperty` refuse sans `confirmSuspect: true` ; l'interface affiche les motifs et une case « J'ai vérifié ces signaux et je valide » ; la confirmation est inscrite au journal d'audit (modérateur, date, score, version des règles). Contrôle côté serveur, pas seulement dans l'interface.
- **Signaux non visuels** ajoutés au moteur existant (même score, même table, poids documentés) :
  - description quasi identique à celle d'une autre annonce d'un autre compte (similarité trigramme, extension `pg_trgm` déjà disponible) ;
  - même adresse normalisée chez un autre propriétaire ;
  - numéro de téléphone écrit dans la description et présent sur des annonces d'autres comptes ;
  - prix anormal : hors de l'intervalle [médiane / 3 ; médiane × 3] des annonces publiques de même ville, type et offre (seulement si au moins 5 comparables) ;
  - rythme : plus de 5 annonces créées en 24 h par le même compte ;
  - compte créé depuis moins de 7 jours et identité non vérifiée.
- **Couverture** : annonces sans photo analysées sur les seuls signaux non visuels ; nouvelle analyse quand une annonce revient en modération après modification (la tâche `listing-enrich` compare la date de dernière analyse à la date de retour en attente).
- **Traçabilité** : colonne `rules_version` dans `listing_verifications`. Les motifs ne sont jamais montrés au propriétaire ni au public.

### C5 — Import CSV

- Page `/owner/properties/import`, accessible aux rôles OWNER et AGENCY (vérifiés côté serveur), avec un bouton « Importer » dans « Mes annonces » et dans le portefeuille agence. Les agences créent déjà leurs annonces depuis l'espace propriétaire : une seule page évite deux flux.
- Modèle CSV téléchargeable et documentation des colonnes, limitées à ce que la création normale sait valider : `reference_externe` (obligatoire), `titre`, `description`, `offre` (location / vente), `type`, `prix`, `pays`, `ville`, `quartier`, `adresse`, `chambres`, `salles_de_bain`, `surface_m2`, `equipements` (liste séparée par « | »), `latitude`, `longitude` (facultatives).
- **Analyseur maison** (RFC 4180, séparateur `,` ou `;`, UTF-8 avec ou sans BOM) : aucune dépendance ajoutée. Limites : 1 Mo, 500 lignes, 5 imports par heure et par compte (compteur en base, pas seulement en mémoire).
- **Deux étapes** : analyse et prévisualisation (lignes valides, invalides avec motif, doublons), puis confirmation explicite.
- **Création** : la logique de `createProperty` est extraite en une fonction commune appelée par le formulaire et par l'import, avec le client utilisateur : le garde-fou 00078 s'applique, statut forcé à « en attente », propriétaire = l'utilisateur connecté (aucune colonne propriétaire dans le CSV).
- **Doublons** : colonne `import_ref` sur `properties` avec index unique `(owner_id, import_ref)` ; réimporter le même fichier ne recrée rien et le rapport l'indique.
- **Traçabilité** : table `listing_imports` (utilisateur, nom et empreinte du fichier, état, compteurs, erreurs par ligne). Le rapport d'erreurs téléchargeable neutralise les formules (cellules commençant par `=`, `+`, `-`, `@`).
- Chaque annonce importée déclenche l'analyse anti-fraude (signaux non visuels, C4).

## 4. Migrations proposées (aucune appliquée)

Numérotation à partir de 00080. Chaque migration est additive, accompagnée de son script de retour arrière (`DROP` des objets créés), et ne supprime ni ne réécrit aucune donnée existante.

| Migration | Sous-lot | Contenu | Retour arrière |
|---|---|---|---|
| 00080_public_visibility_guard | C0 | Déclencheur : `AVAILABLE` sans `approved_at` devient `PENDING_REVIEW`, tous rôles. Contrôle préalable : nombre d'annonces disponibles sans validation (attendu : 0). | `DROP TRIGGER`, `DROP FUNCTION` |
| 00081_saved_search_alerts | C2 | `saved_searches.criteria_hash` + index unique partiel ; table `saved_search_matches` (RLS : lecture par le titulaire, écriture serveur). Les doublons existants sont conservés : l'index n'est créé que s'il n'y en a pas, sinon avertissement. | `DROP TABLE`, `DROP INDEX`, `DROP COLUMN` |
| 00082_listing_availability_events | C3 | Table d'historique append-only + index `(property_id, occurred_at)` ; index sur `availability_confirmed_at`. | `DROP TABLE`, `DROP INDEX` |
| 00083_verification_rules_version | C4 | `listing_verifications.rules_version` ; index `(property_id, created_at desc)`. | `DROP COLUMN`, `DROP INDEX` |
| 00084_listing_imports | C5 | Table `listing_imports` ; `properties.import_ref` + index unique partiel `(owner_id, import_ref)`. | `DROP TABLE`, `DROP COLUMN` |

Nouvelle variable : `ALERTS_UNSUBSCRIBE_SECRET` (C2), à créer dans SSM `/kaza/prod/`. Nouvelle tâche planifiée : `search-alerts` à 7 h 30 UTC (C2), ajoutée dans `infra/aws/server/deploy.sh`.

## 5. Sécurité et permissions

- Visibilité : une seule règle, appliquée côté serveur et doublée en base ; 404 non révélatrice.
- Alertes : chaque recherche n'est lisible et supprimable que par son titulaire (RLS existante, testée) ; la tâche tourne côté serveur avec les droits d'administration mais ne lit que les annonces publiques ; aucun champ privé dans les e-mails ; lien de désinscription signé et limité à l'utilisateur concerné.
- Fraîcheur : seul le propriétaire (ou l'administration) peut confirmer ; historique non modifiable par l'utilisateur.
- Anti-fraude : score et motifs réservés à l'administration (pas de politique de lecture pour les autres rôles, déjà le cas) ; confirmation « suspecte » vérifiée côté serveur.
- Import : rôle vérifié côté serveur, propriétaire imposé par la session, statut imposé, garde-fou de la base actif, limites de taille et de fréquence persistées, aucune évaluation du contenu, formules neutralisées à l'export.
- Hors périmètre, non modifiés : paiements, séquestre, points, solde.

## 6. Risques et dépendances

| Risque | Parade |
|---|---|
| C0 masque des annonces aujourd'hui en ligne sans `approved_at` | Vérifié le 29/11 en production : 0 annonce disponible sans validation (et 0 annonce disponible au total à cette date). Contrôle refait juste avant le déploiement. |
| Le nouveau déclencheur de 00080 bloque une écriture légitime d'administration | Il n'agit que sur `AVAILABLE` sans validation ; toutes les validations écrivent les deux colonnes ensemble. Tests des 6 chemins d'écriture listés. |
| Régression de la recherche (page de 1 900 lignes) | Analyse des paramètres sortie dans un module testé ; le test de comparaison avec la base est étendu aux soumissions de formulaire. |
| Redirection `/properties` → `/search` et référencement | Redirection permanente ; les fiches `/properties/<id>` ne changent pas. |
| Alertes envoyées en double ou jamais | Clé unique en base, marquage après succès, idempotence Resend, test « échec puis reprise ». |
| Domaine d'envoi pénalisé par les alertes | Un e-mail par jour au plus, désinscription en un clic, consentement explicite. |
| Faux positifs anti-fraude | Score indicatif, décision humaine, motifs lisibles, aucun rejet automatique. |
| CSV hostile | Analyseur limité, validations du formulaire normal, statut imposé. |
| Dépendance entre sous-lots | C2 et C3 réutilisent la règle de visibilité de C0 et la requête de C1 ; C5 réutilise les signaux de C4. Ordre C0 → C5 respecté. |

## 7. Plan de tests

Les tests de base de données tournent sur le Postgres local (`kaza-pg`), ceux des pages sur le serveur local (port 3007), comme au lot 1.

| Bloc | Tests prévus |
|---|---|
| C0 Visibilité | Accès anonyme à une annonce dans chaque statut (disponible validée → 200 ; en attente, brouillon, rejetée, masquée, hors marché, archivée, louée, réservée, vendue → 404 sans titre) ; accès propriétaire et administrateur → 200 ; fin de bail, annulation de réservation et location terminée sur une annonce non validée → reste invisible ; recherche, plan du site, API, comparateur sans annonce non validée ; déclencheur 00080 testé en SQL. |
| C1 Recherche | `/properties` → 308 vers `/search` avec paramètres conservés ; liens étudiants sans `targets`. Matrice : chaque filtre seul, puis combinés ; pays/ville/quartier après soumission du formulaire ; `q` + ville ; deux types ; colocation ; bornes inversées ; équipements avec synonymes ; barre de l'accueil ; paramètre étudiant ; total = nombre de résultats parcourus sur toutes les pages ; dernière page incomplète ; tri stable ; paramètres conservés ; erreur SQL simulée → message d'erreur distinct. Repères de l'audit : Cotonou (155), Fidjrossè (≈ 51), appartement + maison (131). |
| C2 Alertes | Critères canoniques (ordre des clés) ; doublon refusé ; relance = mêmes résultats ; annonce validée correspondante → 1 correspondance ; deux exécutions → toujours 1 ; e-mail regroupé (plusieurs annonces, 1 e-mail) ; préférence désactivée → aucun e-mail ; désinscription ; échec Resend simulé puis reprise sans doublon ; annonce en attente ou retirée avant l'envoi → exclue ; e-mail sans adresse exacte. |
| C3 Fraîcheur | Horloge simulée : 13 j (normale), 14 j (à confirmer, rappel unique, toujours dans les résultats), 30 j (retirée, événement `EXPIRED`, affichée « retirée faute de confirmation »), réactivation par le propriétaire (de nouveau en ligne, cycle remis à zéro), après confirmation (normale, événement enregistré), validation après 40 jours d'attente (cycle remis à zéro, aucun retrait le lendemain), exécutions répétées (idempotence), déclassement à tri égal, tri par prix respecté, aucun badge « à confirmer » sur la fiche publique ni dans les résultats. |
| C4 Anti-fraude | Score et verdict visibles en modération, absents pour propriétaire et public ; validation d'une « suspecte » refusée sans confirmation, acceptée avec, journalisée ; aucun changement de statut automatique ; nouvelle analyse après modification ; annonce sans photo analysée ; chaque nouveau signal testé avec un cas positif et un négatif. |
| C5 Import | Fichier valide ; colonnes manquantes ; valeurs invalides ; doublon dans le fichier ; réimport ; taille et lignes dépassées ; 6e import dans l'heure refusé ; propriétaire et agence autorisés, locataire refusé ; impossible de créer pour un autre compte ; annonces créées en attente ; rapport d'erreurs ; formule neutralisée ; séparateur `;` et BOM. |
| Non-régression | Parcours à deux comptes du lot 1 (21 contrôles), tests unitaires existants, garde-fou de modération (9 cas), vérification des types et lint ; contrôle mobile des pages modifiées (recherche, préférences, import, file de modération). |

## 8. Découpage et déploiement

| Sous-lot | Contenu | Migrations | Dépend de | Déploiement |
|---|---|---|---|---|
| C0 | Visibilité | 00080 | — | Seul, en priorité, après instantané de la base |
| C1 | Recherche, comptage, pagination | aucune | C0 | Après validation de C0 |
| C2 | Recherches enregistrées, alertes | 00081 | C0, C1 | + secret de désinscription + tâche planifiée |
| C3 | Fraîcheur, déclassement | 00082 | C0, C1 | — (règle à 30 jours décidée : conservée) |
| C4 | Anti-fraude, modération | 00083 | C0 | — |
| C5 | Import CSV | 00084 | C0, C4 | — |

Pour chaque sous-lot : instantané RDS avant migration, déploiement, vérification en production (pages publiques, requêtes de contrôle), rapport (fichiers, migrations, tests et résultats exacts, risques, retour arrière). Retour arrière : image précédente conservée sur le serveur (5 versions) et script `DROP` de la migration. Pas de passage au sous-lot suivant sans votre validation.

## 9. Fichiers concernés par sous-lot

Liste prévisionnelle ; tout écart constaté pendant l'implémentation sera signalé dans le rapport du sous-lot.

**C0 — Visibilité**
- Nouveaux : `src/lib/listings/visibility.ts`, `supabase/migrations/00080_public_visibility_guard.sql`, `tests/db/public-visibility.sql`, `tests/e2e/listing-visibility.mjs`.
- Modifiés : `src/app/(main)/properties/[id]/page.tsx`, `src/lib/queries/properties.ts`, `src/lib/queries/property-search.ts`, `src/lib/queries/geo-stats.ts`, `src/app/sitemap.ts`, `src/app/api/v1/properties/route.ts`, `src/actions/compare.ts`, `src/app/(main)/agences/[slug]/page.tsx`, `src/lib/rentals/end-leases.ts`, `src/actions/owner-rentals.ts`, `src/actions/agency-rentals.ts`, `src/actions/property-offers.ts`.
- Supprimé : `src/lib/db/queries/properties.ts` (code mort, après vérification) et sa référence dans `src/lib/db/queries/index.ts`.

**C1 — Recherche**
- Nouveaux : `src/lib/search/params.ts`, `src/lib/search/amenities.ts`, `tests/search/params.test.ts`, extension de `tests/search/search_smoke.py` (soumissions de formulaire).
- Modifiés : `src/app/(main)/search/page.tsx`, `src/lib/queries/property-search.ts`, `src/lib/queries/geo-stats.ts`, `src/components/property/property-search-bar.tsx`, `src/components/search/sort-select.tsx`, `src/components/maps/listings-map.tsx`, `src/app/(main)/properties/page.tsx` (redirection), `src/app/(main)/cities/[slug]/page.tsx`, `src/app/(main)/student-living/page.tsx`, `src/app/(dashboard)/owner/properties/[id]/edit/edit-form.tsx` (libellés d'équipements), `src/components/property/search-save-actions.tsx` (texte provisoire), `tests/e2e/search.spec.ts` (mise à jour).

**C2 — Recherches enregistrées et alertes**
- Nouveaux : `supabase/migrations/00081_saved_search_alerts.sql`, `src/lib/search/criteria.ts`, `src/lib/alerts/digest.ts`, `src/app/api/cron/search-alerts/route.ts`, `src/app/(main)/alertes/desinscription/page.tsx` (+ action), `tests/alerts/digest.test.ts`.
- Modifiés : `src/actions/saved-searches.ts`, `src/components/property/search-save-actions.tsx`, `src/components/property/saved-search-list.tsx`, `src/app/(dashboard)/settings/notifications/notifications-client.tsx`, `src/actions/settings.ts`, `src/lib/notifications/resend.ts` (en-têtes de désinscription), `src/lib/notifications/email-template.ts`, `infra/aws/server/deploy.sh` (tâche planifiée), `.env.example`.

**C3 — Fraîcheur**
- Nouveau : `supabase/migrations/00082_listing_availability_events.sql`.
- Modifiés : `src/lib/listings/freshness.ts`, `src/app/api/cron/listing-freshness/route.ts`, `src/actions/properties.ts` (confirmation, réactivation), `src/actions/admin.ts` (validation, réaffichage), `src/lib/queries/property-search.ts` (tri), `src/app/(dashboard)/owner/properties/properties-list.tsx`, `src/app/(dashboard)/owner/properties/property-card-actions.tsx`, pages équivalentes de l'espace agence, `src/app/(admin)/admin/properties/properties-table.tsx`, `tests/listings-freshness.test.ts`.

**C4 — Anti-fraude**
- Nouveaux : `supabase/migrations/00083_verification_rules_version.sql`, `src/lib/verification/signals.ts` (signaux non visuels), `tests/verification/signals.test.ts`.
- Modifiés : `src/lib/verification/run.ts`, `src/app/api/cron/listing-enrich/route.ts`, `src/actions/admin.ts` (`approveProperty`), `src/app/(admin)/admin/properties/page.tsx`, `properties-table.tsx`, `property-review-modal.tsx`, `property-mod-actions.tsx`, `src/lib/queries/admin.ts`.

**C5 — Import CSV**
- Nouveaux : `supabase/migrations/00084_listing_imports.sql`, `src/lib/import/csv.ts`, `src/lib/import/listing-rows.ts`, `src/actions/listing-import.ts`, `src/app/(dashboard)/owner/properties/import/page.tsx` (page unique pour les deux rôles : les agences créent déjà leurs annonces depuis `/owner/properties/new`), composant d'aperçu, `public/modeles/kaabo-import-annonces.csv`, `docs/import-annonces.md`, `tests/import/csv.test.ts`, `tests/e2e/listing-import.mjs`.
- Modifiés : `src/actions/properties.ts` (extraction de la création commune), `src/app/(dashboard)/owner/properties/page.tsx` et `src/app/(dashboard)/agency/portfolio/page.tsx` (bouton « Importer »).

## 10. Décisions

Toutes les décisions nécessaires sont prises (section 1). Aucune décision n'est attendue avant C0. Toute nouvelle question rencontrée pendant l'implémentation sera présentée avant d'écrire une règle irréversible.
