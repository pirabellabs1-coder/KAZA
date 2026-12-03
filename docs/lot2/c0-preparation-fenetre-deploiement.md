# Lot 2 — C0 : préparation de la prochaine fenêtre de déploiement

29 novembre 2026, vers 11 h 15 UTC. Audit en lecture seule : rien modifié, rien supprimé, aucune permission touchée, aucune migration, aucun déploiement.

## État du serveur (instance Kaabo `i-02697605983480f85`)

| Élément | Constat | Appréciation |
|---|---|---|
| CPU (2 cœurs) | 96,8 % inactif | normal |
| Mémoire | 1 909 Mo au total ; 1 346 utilisés, **416 disponibles** | juste : `dockerd` seul occupe 39 % (~750 Mo), `next-server` 11 % |
| Swap | `/swapfile` 2 Go (1,4 Go utilisés) + **`/swapfile2` 3 Go actif** (58 Mo utilisés) | voir ci-dessous |
| Disque | 30 Go ; 22 Go utilisés ; **8,8 Go libres** (71 %) | dont **15,6 Go de cache de construction Docker** récupérable |
| Conteneurs | `kaza-app-1` sur **`kaza-web:20261129093650`, en bonne santé** ; `kaza-caddy-1` actif depuis 14 h | conforme |
| Images | 12 versions `kaza-web` conservées (dont 20261129093650, 083225, 081337 pour le retour arrière) ; `latest` = 20261129093650 | conforme |
| Résidu de construction | dossier `/opt/kaza-build` (construction annulée) | sans effet ; effacé au début de la prochaine construction |
| Fichiers de déploiement sur le serveur | `/opt/kaza` : scripts de la version en ligne, migrations jusqu'à 00080 | conforme |
| Tâches planifiées | `listing-enrich` répond 200 (dernière exécution 11 h 00 UTC) | conforme |

### `/swapfile2`

- **Toujours actif** (3 Go, 58 Mo utilisés). Il est créé et activé par chaque construction d'image, puis désactivé à la fin ; la construction annulée n'a pas atteint l'étape de désactivation.
- **Non déclaré dans `/etc/fstab`** : il ne sera pas réactivé après un redémarrage du serveur.
- Conséquences de son maintien :
  - aucune sur le site ; il offre même une marge en cas de pic de mémoire ;
  - il occupe 3 Go de disque (comme d'habitude : le fichier n'est jamais supprimé, seulement désactivé) ;
  - la prochaine construction le réutilisera (activation sans effet s'il l'est déjà) puis le désactivera à la fin.
- Recommandation : le laisser tel quel ; aucune action nécessaire avant la fenêtre.

## État du code

- Commit **`41eda57`** présent localement et sur GitHub (`origin/aws-migration`) ; c'est le `HEAD` actuel, sans aucun écart.
- Dépôt propre (seul `AGENTS.md`, non suivi, hors `supabase/` et `infra/aws/`).
- Contenu C0 vérifié dans le commit : règle des personnes liées (`LINK_RULES`), `deploy.sh` avec l'image vérifiée avant les migrations.
- Tests relancés ce jour sur ce commit : visibilité **41/41**, script de déploiement **28/28**.

### Artefacts pour le prochain déploiement

| Artefact | Disponible | Utilisable |
|---|---|---|
| Archive source, script de construction, empreinte du commit, bundle de la tentative `20261129110219` (S3) | oui, tailles vérifiées à l'envoi | **non pour une reprise** : l'image `20261129110219` n'a jamais été construite (construction annulée), donc `--resume 20261129110219` s'arrêterait avant toute migration |
| Paramètres de déploiement (SSM : `ECR_URI`, `S3_BUCKET`, `INSTANCE_ID`, `SITE_HOST`) | oui | oui |
| Accès AWS local (profil `novakou`, utilisateur `novakou-deploy`) | oui | oui |

Le prochain déploiement sera donc un **déploiement complet** (nouvelle construction d'environ 15 minutes, nouveaux artefacts vérifiés).

## État des sauvegardes

| Instantané | Base | Moteur | Statut | Créé (UTC) | Chiffré |
|---|---|---|---|---|---|
| **`kaza-db-avant-c0-corrections-20261129`** | **kaza-db** | PostgreSQL 17.9 | disponible (100 %) | 29/11 10:59:02 | oui |
| `kaza-db-avant-lot2-c0-20261129` | kaza-db | | disponible | 29/11 09:21:08 | |
| `kaza-auto-20261129` (nocturne) | kaza-db | | disponible | 29/11 00:41:12 | |
| `kaza-avant-lot1-20261129` | kaza-db | | disponible | 28/11 23:24:10 | |
| `kaza-avant-lot2-c0-20261129` | **axi-db** (créé par erreur) | | disponible, conservé | 29/11 09:20:44 | |

Plus les instantanés automatiques RDS (rétention 1 jour). Aucune migration n'est prévue dans ce déploiement : l'instantané du 29/11 10:59 reste valable, un nouveau sera pris au début de la fenêtre.

## Risques identifiés

| # | Risque | Probabilité | Impact | Parade |
|---|---|---|---|---|
| 1 | **Mémoire insuffisante pendant la construction** sur le serveur de production (416 Mo disponibles, `dockerd` à ~750 Mo, swap déjà sollicité) : construction très lente, échec, ou ralentissement du site | moyenne | ralentissement du site ; échec sans bascule | fenêtre à faible trafic ; vérifier la mémoire juste avant ; le script s'arrête sans migrer si l'image manque |
| 2 | **Disque** : 8,8 Go libres ; une construction ajoute environ 1 à 2 Go ; 15,6 Go de cache récupérable | faible | échec de construction sans bascule | si moins de 5 Go libres au début de la fenêtre : purge du cache de construction (à valider, c'est une modification) |
| 3 | **Première exécution réelle** de la nouvelle ordonnance de `deploy.sh` (image avant migrations) et de la vérification des envois | faible | arrêt du déploiement (sans bascule si l'image manque) | testée en bac à sable (28/28) ; retour arrière par l'image `20261129093650` |
| 4 | Coupure de quelques secondes au redémarrage du conteneur | certaine | très faible | fenêtre à faible trafic |
| 5 | Construction longue sur le serveur de production (aucun environnement de construction séparé) | certaine | ralentissement pendant ~15 min | fenêtre à faible trafic ; à terme, construction hors production |
| 6 | Interruption côté poste local (réseau, mise en veille) pendant la construction | faible | déploiement à mi-parcours | la commande de reprise s'affiche ; elle n'est valable que si l'image a été construite |
| 7 | Stockage des instantanés manuels (5 instantanés manuels de 20 Go) | certaine | coût de stockage au-delà de la part gratuite | décision de conservation à prendre plus tard (aucune suppression sans votre accord) |

## Recommandation pour le prochain déploiement

1. **Fenêtre** à faible trafic (soirée ou matin tôt, heure du Bénin), environ 30 minutes, vous disponible pour les 13 contrôles.
2. **Juste avant**, en lecture seule : mémoire disponible, disque libre, conteneur en bonne santé, dépôt propre sur `41eda57` (ou commit validé ultérieur).
3. **Si disque < 5 Go** : purge du cache de construction Docker, seulement avec votre accord.
4. **Instantané** de `kaza-db` au nom de la fenêtre.
5. **Déploiement complet** (pas de reprise possible) :

   ```powershell
   & "C:\Program Files\Git\bin\bash.exe" -c "cd /c/Users/HP/KAZA && AWS_PROFILE=novakou bash infra/aws/deploy-from-local.sh"
   ```

6. **Vérifications** : image en service, migrations inchangées (00080 la dernière), pages publiques, puis les 13 contrôles du guide avec vos comptes de test.
7. **Retour arrière** si besoin : redéploiement de l'image `kaza-web:20261129093650` (aucune migration à défaire).
