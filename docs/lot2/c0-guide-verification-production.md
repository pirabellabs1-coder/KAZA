# Lot 2 — C0 : guide de vérification en production avec des comptes de test

À dérouler ensemble, **après** le déploiement des corrections C0 (règle des personnes liées), sur https://immo-kaabo.com. Je ne saisis aucun identifiant : vous créez et utilisez les comptes, je vous guide et je contrôle la base en lecture seule.

## 0. Préparation (vous)

| Compte | Rôle | Comment le créer |
|---|---|---|
| **P** | Propriétaire | Inscription « Propriétaire » avec une adresse de test que vous contrôlez (ex. alias `+kaabo-p`). 2FA si demandée. |
| **L** | Locataire lié | Inscription « Locataire » avec une adresse de test (alias `+kaabo-l`). |
| **N** | Compte non lié | Inscription « Locataire » ou « Propriétaire » (alias `+kaabo-n`). Si **propriétaire**, il sert aussi au contrôle 7. |
| **A** | Administrateur | Votre compte d'administration existant. |

N'utilisez aucun mot de passe réel d'un autre service. Les e-mails de bienvenue partiront vers ces adresses de test (normal).

Avec **P** : créer deux annonces simples, sans paiement :
- **X1** « TEST C0 publique » : la soumettre, puis la valider avec **A** dans la file de modération ;
- **X2** « TEST C0 en attente » : la soumettre et la laisser en attente.

Notez l'identifiant de chaque annonce (fin de l'adresse `/properties/<identifiant>`, visible par **P** depuis « Mes annonces »). Communiquez-les moi : je vérifie leur état en base (lecture seule).

## 1. Matrice de contrôle

| # | Compte | Action | Attendu | Résultat |
|---|---|---|---|---|
| 1 | Anonyme (fenêtre privée) | Ouvrir `/properties/<X1>` | Fiche affichée | |
| 2 | Anonyme | Ouvrir `/properties/<X2>` | Page « introuvable », aucun titre | |
| 3 | N | Ouvrir `/properties/<X2>` | Page « introuvable » | |
| 4 | N | Chercher « TEST C0 » sur `/search` | Seule X1 apparaît | |
| 5 | P | Ouvrir `/properties/<X2>` | Fiche affichée | |
| 6 | P | « Mes annonces » → X2 → calendrier | Accessible | |
| 7 | N (propriétaire) | Ouvrir `/owner/properties/<X2>` et `/owner/properties/<X2>/availability` | Page « introuvable » | |
| 8 | A | Ouvrir X2 depuis l'administration, puis par `/properties/<X2>` | Fiche affichée | |
| 9 | L | Ajouter X1 aux favoris ; A masque X1 ; L ouvre « Favoris » | X1 n'apparaît plus | |
| 10 | L | Ouvrir `/properties/<X1>` masquée | Page « introuvable » | |
| 11 | L | Tenter « Demander une visite » sur X1 masquée (si la page était restée ouverte) | « Annonce introuvable » | |
| 12 | A | Réafficher X1 | X1 visible de nouveau par tous | |
| 13 | Anonyme | Ouvrir `https://immo-kaabo.com/sitemap.xml` | X1 présente, X2 absente | |

Je vérifie en parallèle, en lecture seule : statut et date de validation de X1 et X2, absence de favori sur une annonce non publique, absence d'annonce « disponible » non validée.

## 2. Hors production (déjà prouvé en local)

Les cas suivants exigent une réservation payée, une location signée ou une vente : ils ne sont **pas** rejoués en production pour éviter tout paiement réel ; ils sont couverts par `tests/listings/visibility.test.ts` (39 tests) et `tests/e2e/listing-visibility.mjs` (29 contrôles) :
- offre avec acompte versé ou vente conclue → accès ; offre refusée, annulée, retirée → aucun accès ;
- location en préparation, en cours, terminée depuis moins de 90 jours → accès ; au-delà, annulée ou résiliée → aucun accès ;
- candidature en attente ou acceptée → accès ; refusée ou retirée → aucun accès ;
- visite (tout état) → aucun accès à une annonce réservée, louée ou vendue.

## 3. Nettoyage

Avec **P** : archiver X1 et X2 (ou les supprimer, à votre choix). Les comptes de test peuvent être conservés pour les prochains sous-lots ou supprimés depuis l'administration. Je confirme en lecture seule qu'il ne reste rien de visible publiquement.
