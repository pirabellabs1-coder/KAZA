# Procédure d'incident

Document 1, § 18.2. Les commandes s'exécutent sur l'EC2 via SSM (`aws ssm send-command`), dans `/opt/kaza`, en root.

## 1. Détection

Trois sources :
- un e-mail d'alerte (`OPS_ALERT_EMAILS`) ;
- la rubrique **Monitoring** de la console d'administration ;
- un signalement d'un utilisateur ou de la sonde externe.

## 2. Qualification (5 minutes)

| Question | Où regarder |
|---|---|
| Le site répond-il ? | `curl -sI https://immo-kaabo.com/` |
| Quels conteneurs, dans quel état ? | `docker ps` |
| Que disent les journaux récents ? | `docker logs --tail 200 kaza-app-1` |
| Comment vont le disque et la mémoire ? | `df -h /`, `free -m` |
| La base répond-elle ? | Console RDS, état de `kaza-db` |
| Que s'est-il passé avant ? | Alertes ouvertes et erreurs serveur (Monitoring), `/var/log/kaza-ops.log` |

Gravité :
- **critique** : site indisponible, données en danger, paiements touchés ;
- **majeure** : une fonction clé est en panne ;
- **mineure** : fonction secondaire ou alerte isolée.

## 3. Mesures d'urgence

- **Application en défaut** : `docker compose restart app`. Si cela ne suffit pas, redéployer l'image précédente : `KAZA_IMAGE=<ECR>/kaza-web:<tag précédent> ./deploy.sh`. Les tags se lisent avec `docker images` ou dans ECR.
- **Disque plein** : `docker image prune -af --filter until=72h`. Supprimer aussi les vieilles archives de `/var/log/kaza/app`, après les avoir copiées si l'incident les concerne.
- **Mémoire épuisée** : vérifier qu'aucune construction d'image ne tourne (`ps aux | grep build`), puis redémarrer l'application.
- **Tâche planifiée en échec** : lire `ops_cron_runs.error` (Monitoring), corriger la cause, puis relancer la tâche à la main avec la même commande que dans `/etc/cron.d/kaza`.
- **Base de données perdue ou corrompue** : voir § 5.

## 4. Communication

- **Incident critique ou majeur** : ouvrir un incident dans la table `incidents`. Il apparaît sur la page `/status` publique et dans la rubrique Monitoring.
- **Mise à jour** à chaque changement d'état. **Clôture** avec l'heure de fin.

## 5. Restauration de la base (dernier recours)

À faire **avec l'accord du fondateur**, car l'opération crée une instance RDS, donc un coût.

1. **Choisir le point de reprise :**
   - à la minute près dans les dernières 24 h : `aws rds restore-db-instance-to-point-in-time` ;
   - sinon, l'instantané `kaza-auto-AAAAMMJJ` voulu : `aws rds restore-db-instance-from-db-snapshot`.
2. **Restaurer vers une NOUVELLE instance** (par exemple `kaza-db-restore`), jamais par-dessus `kaza-db`, avec le même groupe de sécurité et le même sous-réseau.
3. **Vérifier la copie :**
   - lancer `restore-test.sh` en l'adaptant (`DATABASE_URL` vers la nouvelle instance), ou faire les contrôles manuels : nombre de lignes, dernière migration ;
   - suivre un parcours de connexion et de recherche.
4. **Basculer :**
   - mettre à jour `/kaza/prod/DATABASE_URL` dans SSM ;
   - relancer `deploy.sh` avec l'image en cours, ce qui régénère `.env` et redémarre l'application.
5. Garder l'ancienne instance arrêtée (pas supprimée) jusqu'à la fin de l'analyse.

## 6. Retour en arrière d'un déploiement

- **Code** : redéployer l'image précédente (§ 3).
- **Migrations** : elles sont écrites pour être compatibles avec la version précédente du code (ajouts seulement). En cas de problème de données, restaurer à partir de l'instantané `kaza-db-avant-<lot>-AAAAMMJJ` pris juste avant (§ 5).

## 7. Après l'incident (sous 48 heures)

Faire une note courte, sans recherche de coupable, qui couvre :
- la chronologie ;
- la cause ;
- l'impact (durée, utilisateurs touchés, données) ;
- ce qui a permis de détecter l'incident, ou ce qui a manqué ;
- les actions correctives, chacune avec un responsable et une date.

Ajouter une règle d'alerte si l'incident n'a pas été détecté automatiquement.
