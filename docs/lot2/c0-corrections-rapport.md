# Lot 2 — C0 : corrections après vérification complémentaire — rapport

29 novembre 2026. **Rien n'est déployé** : les corrections sont commitées sur `aws-migration` et attendent votre accord. Aucune migration, aucune donnée de production touchée, aucune permission AWS modifiée, aucune sauvegarde supprimée. Paiements, séquestre, points et solde non touchés.

Commits : `a1e128e` (règle des personnes liées, script sécurisé), `aafc84a` (suites de la relecture), puis deux commits de tests (`Tests de déploiement : …`).

## 1. Accès des personnes liées (règle validée)

Une annonce **réservée, louée ou vendue** reste visible pour un compte lié seulement si :

| Lien | Donne accès | Ne donne pas accès |
|---|---|---|
| Location | PENDING, ACTIVE ; COMPLETED jusqu'à 90 jours après la fin du bail (borne incluse, heure du Bénin) | CANCELLED, TERMINATED, COMPLETED au-delà de 90 jours ou sans date de fin |
| Offre d'achat | PENDING, ACCEPTED, DEPOSIT_PAID, CLOSED | REJECTED, CANCELLED, WITHDRAWN |
| Candidature | PENDING, ACCEPTED | REJECTED, WITHDRAWN |
| Visite | — | tous les états |

Aucun lien ne donne jamais accès à une annonce en brouillon, en attente, hors marché ou archivée. Le propriétaire et l'administration gardent l'accès complet. En cas d'erreur de lecture, l'accès est refusé.

Fichier modifié : `src/lib/listings/visibility.ts` (`LINK_RULES`, `completedCutoff`, `canViewListing`). Aucune migration.

## 2. Membres d'agence

Aucune modification (décision du 29/11).

## 3. Vérification en production

Guide prêt : `docs/lot2/c0-guide-verification-production.md` — comptes de test que vous créez (propriétaire, locataire lié, compte non lié) et votre compte d'administration, deux annonces de test, 13 contrôles avec résultat attendu, nettoyage. Je ne saisis aucun identifiant ; je vérifie la base en lecture seule pendant le déroulé. Les cas qui exigent un paiement (réservation, vente) restent couverts par les tests locaux.

## 4. Instantanés AWS (conservés tous les deux)

| Identifiant | Base | Créé (UTC) | Statut |
|---|---|---|---|
| `kaza-db-avant-lot2-c0-20261129` | kaza-db (Kaabo) | 29/11 09:21:08 | disponible, conservé |
| `kaza-avant-lot2-c0-20261129` | axi-db (créé par erreur) | 29/11 09:20:44 | disponible, conservé — suppression seulement avec votre accord explicite |

## 5. Sécurisation du déploiement

### Ce qui change

`infra/aws/deploy-from-local.sh`
- **Vérification de chaque envoi** (archive, script de construction, empreinte du commit, bundle) : présence sur S3 et taille identique au fichier local ; **3 tentatives** au plus ; échec = arrêt.
- **Bundle envoyé et vérifié avant la construction** : un problème d'envoi arrête tout avant les 15 minutes de construction.
- **Téléchargements côté serveur** (bundle, archive, script) : 3 tentatives, contrôle de taille, arrêt sinon.
- **Image vérifiée sur le serveur avant toute migration**.
- **Reprise** : `bash infra/aws/deploy-from-local.sh --resume <TAG>` réutilise l'image déjà construite **et le bundle déjà déposé** pour ce TAG ; refusée si le TAG est inconnu, mal formé, construit depuis un autre commit, ou construit par CodeBuild. La commande de reprise est affichée automatiquement en cas d'échec.
- **Déploiement refusé** si `supabase/` ou `infra/aws/` contiennent des modifications non commitées (le bundle doit correspondre exactement au commit).
- Attente de la commande serveur bornée (environ 1 h 05) ; commande non envoyée détectée.

`infra/aws/server/deploy.sh` : l'image est vérifiée (ou récupérée) **avant** les migrations ; sans image, arrêt sans migrer.

`infra/aws/server/build-on-host.sh` : téléchargement de l'archive avec 3 tentatives et contrôle de taille.

**Conséquence pratique** : il faudra désormais commiter avant de déployer (fini les déploiements de fichiers non commités dans `supabase/` et `infra/aws/`).

### Permission IAM proposée (non appliquée)

Objectif : qu'un fichier absent produise une erreur « introuvable » (404) au lieu d'un « accès refusé » (403) trompeur. **Non nécessaire au bon fonctionnement** : les vérifications ci-dessus suffisent à détecter un fichier absent.

Ajout proposé à la politique en ligne `kaza-app` du rôle `kaza-web-ec2` :

```json
{
  "Effect": "Allow",
  "Action": "s3:ListBucket",
  "Resource": "arn:aws:s3:::kaza-media-144115242691-eun1",
  "Condition": { "StringLike": { "s3:prefix": ["deploy/*", "build/*"] } }
}
```

Conséquences :
- le serveur pourra **lister les noms** des fichiers de déploiement et de construction (`deploy/`, `build/`) ; il les lit déjà ;
- il ne pourra **pas** lister les autres dossiers (photos, vidéos, pièces d'identité, contrats) ; aucun droit de lecture, d'écriture ou de suppression ajouté ;
- risque : si le serveur était compromis, l'attaquant connaîtrait les noms des archives de déploiement (qu'il peut déjà lire s'il en connaît le nom). Risque jugé faible.

Recommandation : facultatif ; à appliquer seulement si vous souhaitez des messages d'erreur plus clairs.

## 6. Tests réalisés (résultats réels)

| Test | Résultat |
|---|---|
| `tests/listings/visibility.test.ts` : chaque lien et chaque état sur réservée/louée/vendue, borne J-89/J-90/J-91, sans date de fin, heure du Bénin, lien sans effet sur brouillon/attente/hors marché/archivée, déclencheur 00080, remises sur le marché, fin de bail | **41/41** |
| `tests/e2e/listing-visibility.mjs` (serveur local) : visite confirmée → 404 ; offre avec acompte → visible ; offre refusée → 404 ; location terminée depuis 91 jours → 404 ; location en cours → visible ; candidature acceptée sur annonce en attente → 404 ; statuts publics, propriétaire, favoris, calendrier | **29/29** |
| `tests/deploy/deploy-script.test.sh` (faux AWS et faux docker ; les commandes serveur sont réellement exécutées dans un bac à sable) : nominal ; bundle perdu 2 fois puis déposé ; bundle jamais déposé (ni construction ni bascule) ; téléchargement serveur impossible (pas de migration, reprise proposée) ; image absente (pas de migration) ; reprise sans reconstruction avec bundle réutilisé ; reprises refusées (TAG inconnu, autre commit, TAG invalide, CodeBuild) ; modification non commitée (aucun envoi) | **28/28** |
| Parcours à deux comptes | **21/21** |
| Modération côté propriétaire | **4/4** |
| Comptage et pagination de la recherche | **19/19** |
| Garde-fou de modération 00078 | **9/9** |
| Tests unitaires existants | **15/15** |
| Types (`tsc`) et lint | sans erreur |

Revue indépendante du code : règle d'accès validée ; défauts relevés sur le script (reprise pouvant reconstruire un bundle différent, migrations possibles sans image en mode CodeBuild, attente SSM sans fin, TAG non validé) et sur la profondeur des tests — **tous corrigés et couverts par les tests ci-dessus**.

## 7. Limites

- La modification de `infra/aws/server/deploy.sh` (image avant migrations) n'est testée qu'en lecture et par la syntaxe : elle s'exécutera pour la première fois au prochain déploiement réel.
- Le guide de vérification en production n'a pas encore été déroulé (il demande vos comptes de test).
- Cause exacte de l'envoi perdu du 29/11 toujours inconnue ; elle ne peut plus passer inaperçue.

## 8. Déploiement (à votre accord)

Ce qui partirait : la nouvelle règle des personnes liées (code applicatif) et les scripts de déploiement. Aucune migration. Procédure : instantané `kaza-db` préalable, puis `AWS_PROFILE=novakou bash infra/aws/deploy-from-local.sh` (dépôt propre requis), vérification en production, puis déroulé du guide avec vous.

Retour arrière : image précédente conservée sur le serveur (`kaza-web:20261129093650`) ; `git revert` des commits listés.
