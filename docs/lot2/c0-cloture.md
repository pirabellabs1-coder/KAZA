# Lot 2 — C0 : clôture

**Statut : C0 clôturé.** Le fondateur l'a validé le 29/11/2026, après lecture du rapport de vérification en production.

## Résultat

- 13 contrôles de production réussis sur 13 (`docs/lot2/c0-guide-verification-production.md`) :
  - 7 faits par le fondateur avec les comptes de test ;
  - 6 faits par Claude, en visiteur anonyme ou côté serveur.
- Réserves documentées, qui ne bloquent pas la suite :
  - Les contrôles 9 (favoris) et 11 (demande de visite) ont été rejoués côté serveur, sans connexion au compte locataire. L'affichage réel de ces pages pour le locataire n'a été prouvé qu'en local, par `tests/e2e/listing-visibility.mjs`.
  - Le masquage puis le réaffichage de X1 ont été faits par la même mise à jour que les boutons de l'administration, mais hors interface. Ces deux actions n'apparaissent donc pas dans le journal d'audit.

## Correctifs livrés pendant la vérification

| Commit | Correctif | État |
|---|---|---|
| 698a24c | Migration 00081 : l'administration lit les paiements, les portefeuilles et le séquestre (lecture seule) | En production, vérifié |
| 3cedfbd | Barre de filtres de `/search` sur une ligne (6 éléments, grille à 5 colonnes) | Voir le rapport C1 |

Le numéro 00081 était réservé à C2 dans la phase B. Les migrations prévues par le plan sont donc décalées d'un cran :

| Sous-lot | Numéro prévu | Nouveau numéro |
|---|---|---|
| C2 | 00081 | 00082 |
| C3 | 00082 | 00083 |
| C4 | 00083 | 00084 |
| C5 | 00084 | 00085 |

## Nettoyage

- X1 (`e0e8aed4-…`) et X2 (`6d24729c-…`) sont archivées, avec les droits du compte P. Les deux fiches répondent 404, et il ne reste aucune annonce publique.
- Les comptes de test P, L et N sont conservés pour les prochains contrôles.
- Aucun instantané AWS n'est supprimé, y compris `kaza-avant-lot2-c0-20261129`, créé par erreur sur `axi-db`.
