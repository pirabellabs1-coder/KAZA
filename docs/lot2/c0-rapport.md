# Lot 2 — Sous-lot C0 : visibilité des fiches — rapport

29 novembre 2026. Commit `16fb723` (branche `aws-migration`, poussé). Déployé en production (image `kaza-web:20261129093650`).

## Résultat

Une annonce n'est publique que si elle est **disponible et validée**. Les fiches non publiques renvoient une vraie 404, identique à celle d'une annonce inexistante (ni titre, ni description, ni image). La règle est appliquée côté serveur, à un seul endroit, et doublée par un déclencheur en base.

| Visiteur | Disponible validée | Réservée, louée, vendue | Brouillon, en attente, hors marché, archivée |
|---|---|---|---|
| Anonyme ou compte non lié | visible | 404 | 404 |
| Personne liée (bail, offre, candidature, visite) | visible | visible | 404 |
| Propriétaire de l'annonce | visible | visible | visible |
| Administration | visible | visible | visible |

Écart assumé par rapport au plan : le plan prévoyait une 404 pour les annonces réservées, louées ou vendues pour tout le monde. Or la fiche affiche déjà « Réservé », « Loué » ou « Vendu » aux acheteurs et locataires, qui y arrivent depuis leurs offres, candidatures et locations. Ces personnes liées gardent donc l'accès ; le public, non.

## Fichiers

**Créés**
- `src/lib/listings/visibility.ts` : règle unique (`PUBLIC_LISTING_SQL`, `isPubliclyVisible`, `canViewListing`, `relistProperty`).
- `supabase/migrations/00080_public_visibility_guard.sql`.
- `src/app/(admin)/loading.tsx`, `src/app/(auth)/loading.tsx`, `src/app/(dashboard)/loading.tsx` (écran de chargement déplacé, voir problèmes).
- `tests/listings/visibility.test.ts` (14 tests), `tests/e2e/listing-visibility.mjs` (25 contrôles).
- `docs/lot2/audit-phase-a.md`, `docs/lot2/phase-b-proposition.md`, ce rapport.

**Modifiés**
- Fiche publique : `src/app/(main)/properties/[id]/page.tsx` (page et métadonnées via `getViewablePropertyById`), `src/lib/queries/properties.ts` (`getViewablePropertyById`, champs `approvedAt`/`ownerId`, filtre de `listPublicProperties` et des statistiques).
- Lecteurs publics filtrés sur la validation : `src/lib/queries/property-search.ts` (liste, total, carte), `src/lib/queries/geo-stats.ts`, `src/app/sitemap.ts`, `src/app/api/v1/properties/route.ts`, `src/actions/compare.ts`, `src/actions/neighborhoods.ts`, `src/app/(main)/agences/page.tsx`, `src/app/(main)/agences/[slug]/page.tsx`.
- Remises sur le marché : `src/lib/rentals/end-leases.ts`, `src/actions/owner-rentals.ts`, `src/actions/agency-rentals.ts`, `src/actions/property-offers.ts` (via `relistProperty`).
- Chemins qui exposaient une annonce non publique (trouvés à la relecture) : `src/actions/favorites.ts` et `src/lib/queries/tenant-activity.ts` (favoris), `src/actions/visits.ts`, `src/actions/applications.ts`, `src/actions/property-offers.ts` (demande de visite, candidature, offre), `src/actions/messages.ts` (titre cité dans une conversation), `src/app/(dashboard)/owner/properties/[id]/page.tsx` et `.../availability/page.tsx` (contrôle du propriétaire).
- `src/lib/listings/freshness.ts` : rappels et retraits limités aux annonces validées.
- `supabase/seed.sql` : annonces de démonstration validées.
- `tests/listings-freshness.test.ts` : jeu de données validé.

**Supprimés**
- `src/app/loading.tsx` (déplacé dans les groupes connectés).
- `src/lib/db/queries/properties.ts` (code mort, aucun import) et sa ligne dans `src/lib/db/queries/index.ts`.

## Migration 00080

- Fonction `properties_public_visibility_guard()` et déclencheur `trg_properties_public_visibility` (`BEFORE INSERT OR UPDATE` sur `properties`, tous rôles) : une annonce mise « disponible » sans validation passe « en attente de modération ».
- Exécuté après le garde-fou 00078 (ordre alphabétique des déclencheurs) ; les validations écrivent statut et date de validation ensemble et ne sont pas affectées.
- Contrôle intégré : signale le nombre d'annonces disponibles sans validation, sans rien modifier.
- **Résultat en production** : appliquée, aucun signalement (0 annonce disponible sans validation ; 0 annonce au total à ce jour). Déclencheur présent ; essai dans une transaction annulée : une insertion « disponible » sans validation ressort « en attente ».

## Tests (résultats réels, serveur local identique au code déployé)

| Test | Résultat |
|---|---|
| `tests/listings/visibility.test.ts` : déclencheur (4), remise sur le marché loué/réservé validé ou non (5), fin de bail automatique (1), droit de consulter par statut et par profil (4) | 14/14 |
| `tests/e2e/listing-visibility.mjs` : anonyme sur 8 statuts, recherche, plan du site, propriétaire sur 8 statuts, favoris, locataire lié et non lié, calendrier | 25/25 |
| Parcours à deux comptes du lot 1 | 21/21 |
| Modération côté propriétaire (`tests/e2e/owner-moderation.mjs`) | 4/4 |
| Comptage et pagination de la recherche (`tests/search/search_smoke.py`) | 19/19 |
| Garde-fou de modération 00078 (`tests/db/moderation-guard.sql`) | 9/9 conformes |
| Tests unitaires existants (notifications, limitation, fraîcheur, signature FeexPay) | 15/15 |
| Types (`tsc`) et lint des fichiers modifiés | sans erreur |
| Données de démonstration (`seed.sql`) | logique vérifiée dans une transaction annulée |

Relecture de sécurité indépendante : 0 bloquant ; 2 majeurs et 5 mineurs, **tous corrigés et retestés** avant le déploiement (favoris, calendrier d'un autre propriétaire, visite/candidature/offre, messagerie, agrégats de quartiers, données de démonstration, rappels de fraîcheur).

## Problèmes rencontrés

1. **404 renvoyées en 200.** L'écran de chargement global (`src/app/loading.tsx`) faisait partir la réponse avant la décision « introuvable ». Il est déplacé dans les espaces connectés ; les pages publiques renvoient désormais de vraies 404 (fiche, annonce inexistante, article de blog introuvable). Effet visible : plus d'écran « Chargement… » entre deux pages publiques (la page précédente reste affichée pendant le chargement).
2. **Déploiement interrompu.** L'image s'est construite, mais le paquet serveur n'a pas été déposé sur S3 ; le serveur a refusé l'étape suivante (403) et la version en ligne n'a pas changé. Reprise avec l'image déjà construite (dépôt du paquet vérifié avant lancement) : succès. Cause exacte du dépôt manquant non identifiée (aucune erreur affichée par le script) ; à surveiller.
3. **Instantané sur la mauvaise base.** Le compte AWS héberge aussi `axi-db` (autre projet). Un premier instantané, `kaza-avant-lot2-c0-20261129`, a visé `axi-db` par erreur — sans effet sur ses données. L'instantané correct de Kaabo a ensuite été pris. Le premier attend votre décision (suppression ou conservation).

## Vérifications en production

- Instantané `kaza-db-avant-lot2-c0-20261129` (base `kaza-db`) disponible avant le déploiement.
- État avant migration : 0 annonce disponible sans validation.
- Migration 00080 inscrite, déclencheur présent, essai en transaction annulée conforme, aucune donnée de test restante.
- Conteneur `kaza-web:20261129093650` démarré et « healthy ».
- Codes HTTP : accueil, recherche, connexion, CGU, FAQ, tarifs, plan du site → 200 ; annonce inexistante et article introuvable → 404.
- Non testé en production avec des comptes réels (pas de saisie d'identifiants sur le site réel) ; comportements authentifiés prouvés en local.

## Retour arrière

1. Code : redéployer l'image précédente, conservée sur le serveur (`kaza-web:20261129083225`) :
   `KAZA_IMAGE=kaza-web:20261129083225 bash /opt/kaza/deploy.sh` (par SSM), ou `git revert 16fb723` puis déploiement.
2. Base (si nécessaire) :
   `DROP TRIGGER IF EXISTS trg_properties_public_visibility ON public.properties;`
   `DROP FUNCTION IF EXISTS public.properties_public_visibility_guard();`
   `DELETE FROM public._migrations WHERE name = '00080_public_visibility_guard.sql';`
   La migration n'a modifié aucune donnée : rien d'autre à restaurer.
3. En dernier recours : restauration de l'instantané `kaza-db-avant-lot2-c0-20261129`.

## Limites et points restants

- Une agence qui fait gérer ses annonces par des membres d'équipe : ces membres ne voient pas les annonces non publiques de l'agence par la fiche publique (ils passent par l'espace de gestion). À confirmer si ce besoin existe.
- Les « personnes liées » incluent aussi les candidatures refusées et les visites annulées (accès aux seules annonces réservées, louées ou vendues). À resserrer si vous le souhaitez.
- Le refus d'accès au calendrier d'un autre propriétaire est vérifié par lecture du code et par le test de son propre calendrier, pas par un second compte propriétaire de test.
- Interface : aucun écran modifié hors l'écran de chargement ; pas de contrôle mobile spécifique nécessaire pour C0.
- Compteur de la tâche de fin de bail : compte une annonce libérée même si elle repart en modération (défaut antérieur, sans effet utilisateur).
