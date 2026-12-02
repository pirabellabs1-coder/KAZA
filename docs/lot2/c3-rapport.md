# Lot 2 — C3 : fraîcheur et disponibilité — rapport

État au 02/12/2026 : implémenté, testé et relu. Le fondateur a donné le 02/12 l'instruction d'enchaîner tous les sous-lots. Références : plan de phase B § C3 et Document 1 § 7.

## 1. État initial

| Élément | Avant C3 |
|---|---|
| Rappel à 14 jours, retrait à 30 jours | Présents (`src/lib/listings/freshness.ts`), sans historique. |
| État « à confirmer » | Absent, et aucun déclassement dans la recherche. |
| Bouton « Confirmer la disponibilité » | Seulement dans le menu « … » de la carte. |
| Annonce retirée | Rien ne distinguait un retrait automatique d'une mise hors marché volontaire. |
| Validation par la modération | Ne remettait pas la fraîcheur à zéro. |
| Fiche publique | Affichait « Disponibilité confirmée le … » même pour une date ancienne. |
| Remise en ligne par le formulaire de modification | Ne valait pas confirmation. |

## 2. Livré

- **Règle unique** (TypeScript `isAwaitingConfirmation` et SQL `awaitingConfirmationSql`) : une annonce est « à confirmer » après 14 jours ou plus sans confirmation, ou sans date fiable. L'état est calculé à partir de la date, jamais stocké. Aucune date de confirmation n'est jamais inventée.
- **Historique en ajout seul** (`listing_availability_events`, migration 00083) :
  - événements : CONFIRMED, REACTIVATED, RESET_ON_APPROVAL, REMINDED, EXPIRED ;
  - pour chacun : acteur, date, source, date de confirmation avant et après ;
  - lecture : propriétaire de l'annonce et administrateur ; aucune écriture possible pour les utilisateurs.
- **Écriture conjointe** : le changement (date, statut ou rappel) et son événement sont écrits dans une seule instruction SQL.
- **Tâche quotidienne** :
  - heure injectable pour les tests ;
  - sélection verrouillée (`FOR UPDATE SKIP LOCKED`) et conditions revérifiées : ni double rappel, ni double retrait, ni retrait d'une annonce tout juste confirmée ;
  - retrait à 30 jours conservé, désormais journalisé EXPIRED.
- **Déclassement dans la recherche** :
  - tri « Pertinence » : les annonces sponsorisées d'abord, puis les confirmées avant les « à confirmer » ;
  - tris explicites : le critère choisi (prix, surface, date) reste prioritaire, la fraîcheur ne départage que les égalités.
- **Aucun signal public** : rien dans les résultats, sur les cartes, dans l'API ou le plan du site. La date « Disponibilité confirmée le … » de la fiche n'apparaît que si la confirmation date de moins de 14 jours (dans le fuseau du Bénin).
- **Espace propriétaire et agence** (`freshness-notice.tsx`) :
  - annonce à jour : dernière confirmation et échéance ;
  - annonce à confirmer : bandeau « À confirmer · retrait de la recherche le … » et bouton « Confirmer la disponibilité » ;
  - annonce retirée par la tâche : bandeau « Retirée faute de confirmation » et bouton « Remettre en ligne ».
- **Modération** : pastille « À confirmer » dans la liste des annonces. La validation et le réaffichage remettent la fraîcheur à zéro (RESET_ON_APPROVAL) ; un échec est journalisé sans bloquer l'action.
- **Remise en ligne par le propriétaire**, depuis le menu ou le formulaire : vaut confirmation réelle (REACTIVATED), uniquement si l'annonce repasse effectivement en ligne.

## 3. Tests

| Suite | Résultat |
|---|---|
| `tests/listings/freshness-c3.test.ts`, voir le détail ci-dessous | 17/17 |
| `tests/e2e/listing-freshness.mjs`, voir le détail ci-dessous | 6/6 |
| Non-régression, en série : C0, C1, C2, finance, ancien test de fraîcheur | 92/92 sur base + 43/43 unitaires |
| Non-régression C0 dans le navigateur | 29/29 |
| Contrôle des types (`tsc`) | 0 erreur |
| Lint | 0 erreur. Un avertissement, déjà présent avant C3, dans un fichier que C3 ne modifie pas. |

`tests/listings/freshness-c3.test.ts` couvre :
- les bornes J-13, J-14, J-15, J-29, J-30 et J-31, à l'heure du Bénin ;
- les bornes exactes, avec une heure injectée ;
- le cas sans date fiable ;
- l'idempotence (second passage sans effet) et deux passages simultanés ;
- la confirmation et la garde sur le propriétaire et le statut ;
- RESET_ON_APPROVAL ;
- le déclassement par prix et par pertinence ;
- l'historique en ajout seul.

`tests/e2e/listing-freshness.mjs` couvre :
- les bandeaux « À confirmer » et « Retirée faute de confirmation » ;
- la confirmation et la remise en ligne, avec leur historique ;
- l'absence de signal public ;
- l'affichage mobile à 375 px.

## 4. Relecture indépendante

Verdict : « Approuvé sous réserve ». Corrigé :
- **Remise en ligne par le formulaire de modification** : vaut désormais confirmation (REACTIVATED).
- **Date et événement** : écrits ensemble. La validation admin n'échoue plus si l'historique est indisponible.
- **Tâche quotidienne** : plus de doublons en cas d'exécutions simultanées.
- **REACTIVATED** : journalisé seulement en cas de retour effectif en ligne.
- **Confirmation** : revérifiée dans la requête (propriétaire et statut).
- **Annonce masquée par la modération** : n'est plus présentée comme « retirée faute de confirmation ».
- **Échéances** : calculées côté serveur.
- **Date publique** : affichée dans le fuseau du Bénin.

Point laissé tel quel, à valider : dans le tri « Pertinence », une annonce sponsorisée « à confirmer » reste devant les annonces confirmées, car le boost passe en premier.

## 5. Mise en production

- Migration 00083 : une table neuve, aucune donnée existante modifiée.
- Instantané préalable `kaza-db-avant-c3-AAAAMMJJ`.
- Contrôles :
  - migration tracée ;
  - `/api/cron/listing-freshness` répond 401 sans jeton et donne un bilan avec ;
  - `/search` et une fiche publique sans aucun signal « à confirmer » ;
  - `/admin` répond 404.
