# Lot 2 — C1 : recherche, comptage, pagination — rapport

**Statut : C1 validé en production par le fondateur le 29/11/2026.**

- **Code :** commit `7ac02a1`, poussé sur `origin/aws-migration`.
- **Mise en ligne :** image `kaza-web:20261129162219`. Aucune migration.
- **Sauvegarde :** instantané préalable `kaza-db-avant-c1-20261129`.
- **Contrôles après mise en ligne, tous réussis :**
  - `/properties` répond 308 vers `/search` ;
  - « Cotonou » saisi sur l'accueil devient la ville sélectionnée ;
  - des bornes inversées affichent le message prévu ;
  - deux types de bien restent cochés après la recherche ;
  - l'administration reste invisible (404).
- **Égalité compteur de ville = total de recherche :** prouvée par les tests locaux, pas encore sur des annonces réelles, car la production n'a aucune annonce publique au moment de la validation.

## 1. Modifications

| Sujet | Avant | Après | Fichiers |
|---|---|---|---|
| Lecture des paramètres | Logique dispersée dans la page ; champs cachés `country` et `city` en double | Une seule fonction `parseSearchParams()`. Un champ simple répété garde sa dernière valeur. Les liens repartent de la forme canonique (`toSearchQuery`) | `src/lib/search/params.ts` (nouveau), `src/app/(main)/search/page.tsx` |
| Barre de l'accueil | `location` et `budget` étaient ignorés par `/search` | `location` : ville connue → ville, sinon texte libre. `budget` : tranche « a-b » ou plancher « a+ » | `params.ts` (la barre elle-même est inchangée) |
| Texte + ville | Le texte libre était supprimé dès qu'une ville était choisie | Texte ET ville combinés ; nouveau champ « Mot-clé » visible dans le formulaire latéral | `page.tsx` |
| Types de bien | Un seul type pris en compte, cases jamais pré-cochées | Plusieurs types (OU entre eux), pré-cochés. Ajout de « Colocation » ; l'alias `type=colocation` est accepté | `property-search.ts`, `page.tsx` |
| Bornes | min > max : requête lancée, zéro résultat | Aucune requête ; message « Le minimum dépasse le maximum » et lien « Inverser les bornes » | `params.ts`, `page.tsx` |
| Prix | Libellé « Prix mensuel » pour tout ; tri mélangeant loyers et prix de vente | Libellé « Loyer mensuel », « Prix de vente » ou « Prix ». Tri par prix sans type d'offre : locations d'abord, puis ventes, avec une mention sous la barre d'outils | `property-search.ts`, `page.tsx` |
| Chambres | Liens qui quittaient le formulaire | Champ du formulaire « Indifférent / 1+ … 5+ » | `page.tsx` |
| Salles de bain | Absent | Nouveau filtre « Indifférent / 1+ / 2+ / 3+ » | `property-search.ts`, `page.tsx` |
| Équipements | Libellé exact uniquement : « Internet » ne trouvait pas « WiFi » | Synonymes : Internet ⇔ WiFi, Wi-Fi, Wifi ; Sécurité 24/7 ⇔ Sécurité ⇔ Gardien. Aucune donnée réécrite | `src/lib/search/amenities.ts` (nouveau), `property-search.ts` |
| Formulaire de modification (propriétaire) | Proposait « WiFi » et « Gardien » | Libellés de l'assistant (« Internet », « Sécurité 24/7 »). Un ancien libellé déjà enregistré reste affiché et décochable | `owner/properties/[id]/edit/edit-form.tsx` |
| « Récentes » | Basé sur la date de création | Basé sur `approved_at`, la mise en ligne effective (tri, filtre « moins de 30 jours », ordre de la carte) | `property-search.ts` |
| Erreur technique | Affichée comme « aucun résultat » | `ok: false`, erreur journalisée ; message « La recherche est momentanément indisponible » | `property-search.ts`, `page.tsx` |
| Compteurs pays et ville | Chargeaient toutes les annonces, ville devinée par l'adresse | Une requête groupée, même règle de visibilité et même correspondance de ville que la recherche : compteur d'une ville = total de `/search` | `src/lib/queries/geo-stats.ts` |
| `/properties` | Liste séparée de 60 annonces | Redirection permanente 308 vers `/search`, paramètres conservés. Les fiches `/properties/<id>` ne changent pas | `src/app/(main)/properties/page.tsx` |
| Pages ville | Requête distincte | Requête de recherche (12 annonces, même total) ; bouton « Voir les N annonces » | `src/app/(main)/cities/[slug]/page.tsx` |
| Page étudiante | `targets=etudiant` ajouté aux liens | Paramètre retiré, autres critères gardés ; ignoré s'il vient d'un ancien lien | `src/app/(main)/student-living/page.tsx`, `params.ts` |
| Carte | Plus de 500 annonces : la carte annonçait à tort « N sans position précise » | Limite partagée `MAP_MARKER_LIMIT` et texte « les 500 plus récentes sur N ». La zone `bbox` n'est pas recopiée dans le formulaire, pour qu'un changement de ville reparte de la nouvelle ville (relecture, constat 2) | `src/lib/search/limits.ts` (nouveau), `listings-map.tsx` |
| Bouton « Alerte » | « Alerte créée — vous serez notifié… », alors qu'aucune alerte n'est envoyée | Texte provisoire « Recherche enregistrée », jusqu'à C2 | `search-save-actions.tsx` |

## 2. Tests

| Suite | Type | Résultat |
|---|---|---|
| `tests/search/params.test.ts` (nouveau) | Unitaire : lieu, alias, types, bornes, chambres et salles de bain, équipements, présentation, aller-retour de la forme canonique | 25/25 |
| `tests/search/query.test.ts` (nouveau) | Intégration, base locale. Couvre : types multiples, synonymes d'équipements, salles de bain, texte + ville, « récentes », 4 tris, pagination, erreur SQL ≠ vide, compteur de ville = total de recherche (y compris une ancienne annonce sans ville) | 15/15 |
| `tests/e2e/search.spec.ts` (réécrit) | Navigateur. Couvre : redirection 308, alias de l'accueil, soumission du formulaire (types multiples, chambres, texte conservés et pré-cochés), texte libre visible et effaçable, zone de carte non conservée au changement de ville, bornes inversées, pagination, accès à une fiche | 8/8, en série |
| `tests/listings/visibility.test.ts` | Non-régression C0 | 41/41 |
| `npx tsc --noEmit` | Types | 0 erreur |
| ESLint (fichiers modifiés) | Qualité | 0 erreur |
| Contrôle manuel (navigateur, local) | Grand écran, mobile 375 px | Filtres pré-remplis, total vérifié en base (5 = 5), pas de débordement horizontal en mobile |

En parallèle (plusieurs navigateurs sur ce poste), deux tests e2e dépassent leur délai, à cause de la lenteur du serveur de développement. Ils passent tous un par un.

## 3. Relecture indépendante (agent `code-reviewer`)

Verdict : « Approuvé sous réserve ». Aucun point bloquant, aucune injection SQL (toutes les valeurs passent en paramètres).

| # | Constat | Suite donnée |
|---|---|---|
| 1 | Le texte libre est appliqué mais invisible : une recherche peut tomber à 0 sans explication | Corrigé : champ « Mot-clé » visible et effaçable dans « Localisation » ; test e2e ajouté |
| 2 | En vue carte, la zone `bbox` était recopiée dans le formulaire : changer de ville gardait l'ancienne zone | Corrigé : la zone n'est plus recopiée ; test e2e ajouté |
| 3 | Pour une ancienne annonce sans ville (« Abomey-Calavi »), le compteur pouvait différer du total de la recherche | Corrigé : l'annonce est comptée pour chaque ville citée dans l'adresse, et le pays est contrôlé ; test d'intégration ajouté |
| 4 | Le compteur d'un pays exclut les annonces sans pays, que la recherche par pays inclut | Documenté dans le code. C1 garantit l'égalité au niveau de la ville |
| 5 | Les liens « Top quartiers » cherchaient par texte, et le slug de ville était faux pour « Lomé » | Corrigé : lien par slug de ville et de quartier, compteur fondé sur la même règle |
| 6 | Les recherches enregistrées ne gardent pas tous les critères (salles de bain, équipements…) | Reporté à C2, où les critères canoniques sont prévus (`canonicalCriteria`) |
| 7 | Le texte « limite atteinte » de la carte s'affichait à tort avec exactement 500 annonces | Corrigé |
| — | Une page ville en panne s'affichait comme « aucune annonce » | Corrigé : message « momentanément indisponible » |

## 4. Écarts avec le plan de phase B

- `property-search-bar.tsx` et `sort-select.tsx` ne sont pas modifiés. Les alias de la barre d'accueil sont traités par `parseSearchParams()`, et le sélecteur de tri conserve déjà les paramètres.
- `tests/search/search_smoke.py` n'est pas étendu. Ses cas sont couverts par `query.test.ts` et `search.spec.ts`.
- Les liens internes vers `/properties` (espace locataire) n'ont pas été changés : ils passent par la redirection.
- La migration 00081 a été utilisée par le correctif de l'administration (lecture de l'argent). Les migrations de C2 à C5 sont donc décalées d'un numéro (voir `c0-cloture.md`).

## 5. Déploiement

Aucun déploiement sans l'autorisation du fondateur. Le déploiement se fera sans migration, comme les déploiements récents, avec un instantané `kaza-db` préalable par précaution. Contrôles prévus après la mise en ligne :

- `/properties` répond 308 ;
- `/search?location=Cotonou` donne la ville sélectionnée ;
- un formulaire avec deux types garde les deux cochés ;
- `/search?minPrice=2&maxPrice=1` affiche le message de bornes inversées ;
- le compteur de Cotonou est égal au total de `/search` pour Cotonou.
