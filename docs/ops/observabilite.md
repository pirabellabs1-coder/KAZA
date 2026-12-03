# Observabilité et résilience de Kaabo

Document 1, § 18. État au 03/12/2026.

## 1. Architecture réelle

| Brique | Où | Remarque |
|---|---|---|
| Application Next.js | Conteneur `kaza-app-1` sur l'EC2 `i-02697605983480f85` (t3.small, 2 Go de RAM, eu-north-1) | Image construite sur l'EC2 même, puis rangée dans ECR |
| Proxy HTTPS | Conteneur `kaza-caddy-1` (Caddy) | Bloque `/api/cron/*` depuis Internet |
| Base de données | RDS `kaza-db` (PostgreSQL 17, PostGIS 3.5), chiffrée | Instance unique, sans réplica |
| Fichiers | S3 et CloudFront | |
| Authentification | Cognito | |
| Tâches planifiées | `/etc/cron.d/kaza` sur l'EC2 (heures UTC) | Écrit par `infra/aws/server/deploy.sh` |
| Secrets | SSM Parameter Store `/kaza/prod/*` | Recopiés dans `/opt/kaza/.env`, lisible par root seul |
| E-mails | Resend | Livraison réelle non encore prouvée |

**Point faible principal : tout repose sur un seul serveur.** Si l'EC2 tombe, le site s'arrête, et aucune alerte venant du serveur ne peut partir (§ 4).

## 2. Ce qui est surveillé

Toutes les 5 minutes, la **sonde** (`infra/aws/server/ops-check.sh`, cron root) relève :
- le disque, la mémoire disponible, le swap et la charge ;
- la santé des conteneurs de l'application et de Caddy ;
- la date du dernier instantané RDS disponible ;
- le résultat du dernier test de restauration.

Elle envoie ces mesures à la **surveillance** (`POST /api/cron/ops-watchdog`, appel local au conteneur avec le jeton `CRON_SECRET`). La surveillance :
1. enregistre les mesures (`ops_host_metrics`) ;
2. évalue les règles (`src/lib/ops/rules.ts`) ;
3. ouvre, met à jour ou résout les alertes (`ops_alerts`, une seule alerte ouverte par sujet) ;
4. prévient par e-mail les adresses de `OPS_ALERT_EMAILS` : à l'ouverture, puis un rappel toutes les 24 h tant que l'alerte reste ouverte.

Chaque **tâche planifiée** est tracée dans `ops_cron_runs` : début, fin, succès, durée, bilan, erreur nettoyée. Le suivi passe par l'enveloppe commune `runCronJob` (`src/lib/ops/cron.ts`).

Chaque **erreur serveur** rendue par Next (page, route, action) est comptée dans `ops_app_errors` par `src/instrumentation.ts`. Seuls sont gardés le gabarit de route, la méthode, l'empreinte et un message dont les jetons, mots de passe et e-mails sont masqués. Jamais le corps ni les en-têtes de la requête. Plafond : 60 erreurs enregistrées par minute.

Tout est visible dans la console d'administration, rubrique **Monitoring** : alertes, tâches, serveur, sauvegardes et erreurs.

### Règles d'alerte

| Clé | Niveau | Condition |
|---|---|---|
| `host_metrics_missing` | attention | Aucune mesure de la sonde depuis 15 min |
| `disk_high` | attention si ≥ 80 %, critique si ≥ 90 % (une alerte ouverte ne redescend pas de critique à attention) | Disque `/` |
| `memory_low` | attention ; critique si les deux conditions | Mémoire disponible < 120 Mo, ou swap ≥ 1 800 Mo |
| `app_unhealthy` | critique | Conteneur de l'application pas `healthy` |
| `proxy_down` | critique | Caddy arrêté |
| `backup_missing` | critique | Aucun instantané disponible depuis 26 h |
| `restore_test_failed` | critique | Dernier test de restauration en échec |
| `restore_test_missing` | attention | Aucun test réussi depuis 8 jours (comptés depuis le début du suivi s'il n'y en a jamais eu) |
| `cron_failed:<tâche>` | attention | Dernière exécution en échec |
| `cron_late:<tâche>` | attention | Aucune exécution réussie depuis le délai prévu (`src/lib/ops/schedule.ts`) |
| `app_errors_spike` | attention si ≥ 20, critique si ≥ 100 | Erreurs serveur en 15 min |

## 3. Journaux

- **Application** :
  - archive quotidienne des 24 dernières heures ;
  - archive avant chaque déploiement, car le conteneur recréé perd ses journaux ;
  - les deux dans `/var/log/kaza/app/*.log.gz` (root seul, 14 jours conservés).
- **Tâches planifiées** : `/var/log/kaza-cron.log` (code HTTP de chaque appel) et `ops_cron_runs` (détail, 30 jours conservés).
- **Sauvegarde** : `/var/log/kaza-backup.log`.
- **Test de restauration** : `/var/log/kaza-restore-test.log`.
- **Sonde** : `/var/log/kaza-ops.log` (surveillance injoignable).
- **Déploiement** : sortie de la commande SSM, et `scratchpad/deploy-*.log` sur le poste qui déploie.

Conservation en base : 30 jours pour les mesures, exécutions et erreurs ; 180 jours pour les alertes résolues. Purge faite par la surveillance.

## 4. Limites connues et décisions à prendre

1. **Destinataires des alertes.** Il faut créer le paramètre SSM `/kaza/prod/OPS_ALERT_EMAILS` (adresses séparées par des virgules). Le domaine d'envoi doit aussi être vérifié chez Resend. Sans les deux, les alertes ne sont visibles que dans la console.
2. **Panne complète du serveur.** Une sonde installée sur le serveur ne peut pas signaler sa propre panne. Il faut une sonde **externe** : par exemple un service gratuit de supervision HTTP qui appelle `https://immo-kaabo.com/` toutes les 5 min et prévient par e-mail. Je ne l'ai pas créée, car il faut ouvrir un compte chez un tiers, ce qui revient au fondateur.
3. **Rétention RDS automatique : 1 jour** (plan gratuit). Elle est compensée par un instantané manuel chaque nuit, conservé 7 jours. Passer à 7 jours de restauration à la minute près (PITR) a un coût, et demande l'accord du fondateur.
4. **Mémoire.** L'EC2 a 2 Go de RAM, et environ 900 Mo de swap sont utilisés en temps normal. La construction de l'image se fait sur le même serveur. Il faudra la sortir de la production (Document 1, § 18.1), ou passer à une instance plus grosse (payant).

## 5. Sauvegardes et restauration

- **Instantané chaque nuit** à 01:00 UTC (`backup-snapshot.sh`, `kaza-auto-AAAAMMJJ`), 7 jours conservés. S'y ajoutent la sauvegarde automatique RDS (1 jour) et un instantané manuel avant chaque déploiement (`kaza-db-avant-<lot>-AAAAMMJJ`, jamais supprimé sans accord).
- **Test de restauration chaque dimanche** à 03:40 UTC (`restore-test.sh`) :
  - export de la production (`pg_dump`, TLS vérifié, session en lecture seule ; mot de passe passé par l'environnement, jamais en argument) ;
  - restauration dans une base PostGIS **jetable** sur l'EC2 (512 Mo maximum, swap compris ; image épinglée par empreinte) ;
  - comparaison des tables, contraintes, politiques RLS, index, de la dernière migration et du nombre de lignes de chaque table (comptées avant et après l'export : seules les tables restées stables pendant l'export doivent correspondre exactement) ;
  - test d'une requête PostGIS ;
  - tout est supprimé ensuite.
- **RPO** (perte de données maximale) : environ 5 minutes dans les dernières 24 h (restauration à un instant donné), sinon 24 h (instantané de la nuit).
- **RTO** (délai de remise en service) visé : 2 heures. Voir la procédure dans `docs/ops/incidents.md`. Il n'a pas encore été chronométré : le test de restauration valide le contenu, pas le délai complet de bascule.

## 6. Déploiement

Le déploiement suit `infra/aws/deploy-from-local.sh` :
- le code et les migrations sont pris dans le commit ;
- les artefacts S3 sont vérifiés (taille) ;
- l'image est construite et vérifiée avant toute migration ;
- une reprise contrôlée est possible.

**Avant chaque déploiement :**
- un instantané `kaza-db` ;
- un dépôt propre et un commit poussé.

**Après chaque déploiement :**
- santé du conteneur ;
- pages publiques ;
- routes cron (401 sans jeton) ;
- migrations tracées ;
- rubrique Monitoring sans alerte nouvelle.
