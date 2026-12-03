# Lot 2 — C0 : vérification complémentaire

29 novembre 2026. Analyse en lecture seule : aucun code modifié, aucune migration, aucun déploiement, aucune donnée de production touchée.

## 1. Accès des personnes liées

### Règle actuelle (déployée)

`canViewListing` (`src/lib/listings/visibility.ts`) ouvre une annonce **réservée, louée ou vendue** (et uniquement ces statuts) à toute personne qui a, sur cette annonce, au moins une ligne dans l'une de ces tables, **quel qu'en soit l'état** :

| Lien | États existants (vérifiés en base) | Accès aujourd'hui |
|---|---|---|
| Location (`rentals`) | PENDING, ACTIVE, COMPLETED, CANCELLED, TERMINATED | tous |
| Offre d'achat (`property_offers`) | PENDING, ACCEPTED, REJECTED, DEPOSIT_PAID, CLOSED, CANCELLED, WITHDRAWN | tous |
| Candidature (`rental_applications`) | PENDING, ACCEPTED, REJECTED, WITHDRAWN | tous |
| Visite (`visit_requests`) | PENDING, CONFIRMED, CANCELLED, COMPLETED, NO_SHOW | tous |

Brouillon, en attente, hors marché et archivée restent réservées au propriétaire et à l'administration dans tous les cas.

### Constat

L'accès est **plus large que nécessaire** : un candidat refusé, un acheteur dont l'offre a été rejetée, une visite annulée ou non honorée gardent indéfiniment l'accès à une annonce réservée, louée ou vendue. Le risque reste limité (ces statuts ne contiennent que ce que le public voyait avant ; l'adresse exacte reste masquée selon le choix du propriétaire), mais il n'a pas de justification produit.

### Parcours légitimes vérifiés

- Acheteur : `/buyer/offers` et `/buyer` renvoient vers la fiche ; une offre acceptée, acompte versé ou conclue doit montrer « Réservé » ou « Vendu ».
- Locataire : `/tenant/applications` renvoie vers la fiche ; `/tenant/reviews` aussi, mais **le formulaire d'avis est sur la page des avis, pas sur la fiche** (l'avis exige une location ACTIVE ou COMPLETED, `src/actions/reviews.ts:294`). Le lien vers la fiche y est informatif.
- Une visite n'a plus d'objet quand le bien est réservé, loué ou vendu par quelqu'un d'autre.

### Règle proposée

| Lien | Accès conservé si l'état est | Retiré pour |
|---|---|---|
| Location | PENDING, ACTIVE ; COMPLETED pendant 90 jours après la fin du bail | CANCELLED, TERMINATED, COMPLETED au-delà de 90 jours |
| Offre d'achat | PENDING, ACCEPTED, DEPOSIT_PAID, CLOSED | REJECTED, CANCELLED, WITHDRAWN |
| Candidature | PENDING, ACCEPTED | REJECTED, WITHDRAWN |
| Visite | aucun accès (une visite ne justifie pas de voir un bien déjà réservé, loué ou vendu par un tiers) | tous |

Effet : seuls les acteurs réels de la transaction (locataire en cours ou récent, acheteur engagé, candidat encore en lice) gardent l'accès. Le lien depuis la page des avis peut afficher la 404 pour une location terminée depuis plus de 90 jours ; le titre du logement y reste affiché, l'avis reste possible.

**Modification nécessaire** (si vous validez) : filtres d'état dans `canViewListing` (`src/lib/listings/visibility.ts`) et mise à jour de `tests/listings/visibility.test.ts` et `tests/e2e/listing-visibility.mjs` (un cas autorisé et un cas refusé par lien). Pas de migration. Le délai de 90 jours est une proposition à confirmer.

## 2. Accès des agences et de leurs membres d'équipe

### Constats

- Une agence publie et gère ses annonces **avec son propre compte** (`owner_id` = compte agence ; le portefeuille agence renvoie vers `/owner/properties/new`). Elle est donc couverte par la règle « propriétaire » : accès complet, vérifié par le test e2e (compte propriétaire).
- Les membres d'équipe (`agency_members`, migration 00015) sont aujourd'hui **un annuaire interne** :
  - 0 membre en base locale ; la fonction qui relie un membre à un compte utilisateur (`acceptInvitation`, `src/actions/agency-team.ts:199`) **n'est appelée nulle part** ;
  - aucune politique de la base ni aucune page ne donne à un membre l'accès aux annonces, visites ou locations de l'agence ;
  - les membres servent à l'affectation de prospects et de rendez-vous (`agency_leads`, `calendar_events`), affichée à l'agence seulement.

### Conclusion

Les droits actuels sont **cohérents** avec le fonctionnement de la plateforme : un membre ne peut agir qu'en se connectant au compte de l'agence, et C0 ne lui retire rien qu'il avait. Aucune modification nécessaire pour C0.

### Recommandation (hors C0)

Si un accès multi-utilisateurs des agences est souhaité plus tard, il faudra un chantier dédié : rattachement réel des membres, permissions par rôle (le champ `permissions` existe déjà), et ajout de la règle « membre actif de l'agence propriétaire » dans `canViewListing` et dans les politiques de la base.

## 3. Matrice de vérification authentifiée en production

À réaliser par vous (ou avec vous) : je ne saisis aucun identifiant réel. Préparation sans risque proposée :

1. Créer (ou choisir) quatre comptes : **P** propriétaire, **L** locataire lié, **N** compte non lié, **A** administrateur.
2. Avec **P** : créer une annonce **X1** puis la faire valider par **A** ; créer une annonce **X2** laissée en attente.
3. Avec **L** : demander une visite sur X1, puis **P** l'accepte ; pour le cas « réservée », une offre d'achat acceptée avec acompte serait nécessaire (paiement réel) : je propose de **ne pas** le faire en production et de le couvrir par le test local existant.
4. Noter les identifiants (UUID) de X1 et X2 dans l'adresse des fiches.

| # | Compte | Action | Résultat attendu |
|---|---|---|---|
| 1 | Anonyme (navigation privée) | Ouvrir la fiche X1 (validée) | Fiche affichée |
| 2 | Anonyme | Ouvrir la fiche X2 (en attente) | Page « introuvable », aucun titre |
| 3 | N | Ouvrir X2 | Page « introuvable » |
| 4 | N | Rechercher le titre de X2 sur `/search` | Aucun résultat |
| 5 | P | Ouvrir X2 | Fiche affichée |
| 6 | P | « Mes annonces » → X2 → calendrier | Accessible |
| 7 | N (s'il est propriétaire) | Ouvrir `/owner/properties/<X2>` et `/owner/properties/<X2>/availability` | Page « introuvable » |
| 8 | A | Ouvrir X2 depuis l'administration et par l'adresse publique | Fiche affichée |
| 9 | L | Ajouter X1 aux favoris, puis A masque X1 ; ouvrir « Favoris » | X1 n'apparaît plus |
| 10 | L | Ouvrir X1 masquée par son adresse | Page « introuvable » |
| 11 | A | Réafficher X1 | X1 de nouveau visible pour tous |
| 12 | Tous | Vérifier `https://immo-kaabo.com/sitemap.xml` | X1 présent, X2 absent |

Nettoyage après contrôle : archivage ou suppression de X1 et X2 par **P** (vous décidez).

## 4. Instantanés AWS (vérifiés, rien supprimé)

| Identifiant | Base | Type | Créé (UTC) | Taille | Rôle |
|---|---|---|---|---|---|
| `kaza-db-avant-lot2-c0-20261129` | **kaza-db** (Kaabo) | manuel | 29/11 09:21:08 | 20 Go | Instantané de référence avant C0 |
| `kaza-avant-lot2-c0-20261129` | **axi-db** (autre projet) | manuel | 29/11 09:20:44 | 20 Go | Créé par erreur |
| `kaza-avant-lot1-20261129` | kaza-db | manuel | 28/11 23:24:10 | 20 Go | Avant le lot 1 |
| `kaza-auto-20261129` | kaza-db | manuel (script nocturne) | 29/11 00:41:12 | 20 Go | Sauvegarde quotidienne |

ARN de l'instantané créé par erreur : `arn:aws:rds:eu-north-1:144115242691:snapshot:kaza-avant-lot2-c0-20261129`.

Remarques :
- Son nom commence par `kaza-avant-` : il ressemble à un instantané Kaabo, ce qui peut tromper lors d'une restauration. Le script de rotation nocturne (`infra/aws/server/backup-snapshot.sh:27-28`) ne liste que les instantanés de la base Kaabo dont le nom commence par `kaza-auto-` : il n'est ni supprimé ni compté par erreur (vérifié).
- Les instantanés manuels sont facturés au stockage au-delà de la part gratuite. Recommandation : le supprimer, après votre accord explicite (opération irréversible).

## 5. Erreur 403 lors du déploiement C0

### Faits établis

- L'image a été construite sur le serveur (`kaza-web:20261129093650`).
- Le script local a ensuite affiché « Bundle serveur » puis « Déploiement EC2 » **sans aucune erreur** entre les deux, alors qu'il s'arrête à la première erreur (`set -euo pipefail`).
- Le serveur a reçu un refus (403) en demandant `deploy/bundle-20261129093650.tgz`.
- Ce fichier **n'existait pas** à ce moment-là : il n'est apparu qu'à la reprise (10:58, heure locale), contrairement aux paquets de tous les déploiements précédents, présents sur S3.
- Le rôle du serveur (`kaza-web-ec2`) a le droit de lire `deploy/*` (la reprise a réussi avec ce même rôle) mais pas de lister le dossier : dans ce cas, S3 répond **403 au lieu de 404** pour un fichier absent. Le 403 traduit donc un fichier manquant, pas un problème de droits.
- Le compartiment n'a ni règle de cycle de vie ni versionnement : rien ne supprime les paquets.

### Cause probable

L'envoi local du paquet (`aws s3 cp`, `infra/aws/deploy-from-local.sh:109`) s'est terminé sans erreur visible mais sans déposer le fichier. Cause exacte non prouvée : les journaux disponibles (sortie du script, pas de journal des écritures S3) ne permettent pas de trancher. Hypothèses : interruption réseau du poste Windows ou de l'outil AWS non signalée, ou incident côté client.

### Risques

- Déploiement interrompu à mi-parcours : image construite et marquée `latest`, mais ni migration ni redémarrage. Le site reste sur l'ancienne version (aucune coupure), mais l'état est incohérent jusqu'à la reprise.
- Un redémarrage du serveur relance le conteneur existant (ancienne version) : pas de bascule involontaire. En revanche, une commande manuelle utilisant `kaza-web:latest` démarrerait la nouvelle image sans sa migration.

### Mesures recommandées (modification de `infra/aws/deploy-from-local.sh`, à votre accord)

1. Après chaque envoi S3 (source, script de construction, paquet), **vérifier la présence du fichier** (`aws s3api head-object`, taille attendue) et arrêter le script sinon.
2. **Réessayer** l'envoi jusqu'à 3 fois avant d'échouer.
3. Côté serveur, **réessayer le téléchargement** 3 fois avec un court délai.
4. Ajouter au rôle `kaza-web-ec2` le droit de **lister** le seul préfixe `deploy/` : un fichier absent produira un 404 explicite au lieu d'un 403 trompeur.
5. Envoyer le paquet **avant** la construction de l'image (étape de quelques secondes) : un échec arrête tout avant les 15 minutes de construction.
6. Option de reprise intégrée (`--resume <tag>`) reprenant l'image déjà construite, comme fait manuellement le 29/11.

## Synthèse

| Point | Constat | Risque | Modification proposée |
|---|---|---|---|
| Personnes liées | Accès accordé quel que soit l'état du lien | Faible : accès inutiles et durables | Règle par état (section 1), sans migration |
| Membres d'agence | Annuaire sans compte relié ; agence = propriétaire | Aucun | Aucune pour C0 |
| Contrôle authentifié en production | Non réalisé (pas d'identifiants saisis) | Écart prod/local non exclu | Matrice section 3, avec vous |
| Instantanés | Identifiants confirmés, un sur la mauvaise base | Coût de stockage ; confusion de nom | Suppression après accord ; vérifier le filtre du script nocturne |
| Déploiement S3 | Paquet absent sans erreur affichée | Déploiement à mi-parcours | Vérification après envoi, nouvelles tentatives, ordre des étapes, droit de lister `deploy/` |
