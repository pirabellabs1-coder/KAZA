# Observabilité : rapport de relecture

État au 03/12/2026. Deux relectures indépendantes, sécurité et code, ont porté sur le lot observabilité (migration 00086, `src/lib/ops/*`, scripts `ops-check.sh` et `restore-test.sh`, page Monitoring). Ce document liste ce qu'elles ont relevé et ce qui a été fait. Une relecture ciblée a ensuite porté sur les correctifs.

## Sécurité

| Réf. | Constat | Correctif |
|---|---|---|
| M1 | Le test de restauration laissait un volume Docker anonyme contenant une copie de la base | `docker rm -fv` à la fin, au piège `EXIT` et avant le démarrage |
| m2 | L'URL de la base, mot de passe compris, apparaissait dans les arguments des processus (`ps`) | Connexion par variables `PG*` passées par `docker exec -e VAR` sans valeur ; décodage `%XX` par l'entrée standard |
| m3 | Image non épinglée ; session d'export non protégée en écriture | Image épinglée par empreinte (`sha256:894f…c41f`) ; `PGOPTIONS=-c default_transaction_read_only=on` |
| m4 | Deux surveillances simultanées pouvaient se marcher dessus | Verrou `pg_try_advisory_xact_lock` dans une transaction ; le second passage renvoie `busy` |
| n1 | La sonde comptait une réponse 401 comme un succès | Seul un statut 2xx (`r.ok`) compte comme succès |
| n5 | `cd /opt/kaza` sans contrôle | `cd /opt/kaza \|\| exit 1` |
| — | Les erreurs des tâches planifiées étaient écrites en clair dans les journaux Docker | Message et pile d'appels passent par `scrubMessage` avant `console.error` |
| — | `scrubMessage` couvrait peu de formats | Ajout de Basic, des URL de tout schéma, des clés AWS (`AKIA…`), des clés de paiement (`sk_/pk_/rk_`) et des téléphones ; tests dédiés |

## Code

| Gravité | Constat | Correctif |
|---|---|---|
| Majeur | La purge à 30 jours effaçait l'historique d'une tâche mensuelle : elle ne passait jamais « en retard » | La purge garde la dernière exécution et la dernière réussite de chaque tâche ; test |
| Majeur | Le début du suivi changeait avec la purge | Repère fixe `ops_meta.tracking_since`, écrit par la migration |
| Majeur | Le test de restauration pouvait interroger le serveur temporaire d'initialisation | `pg_isready -h 127.0.0.1` ; échec explicite après 120 s |
| Majeur | Le comptage des lignes, table par table et après coup, signalait des écarts sur les tables actives | Comptage en une requête (`query_to_xml`) avant et après l'export ; seules les tables restées stables doivent correspondre |
| Majeur | Une page Monitoring en erreur si la base était injoignable | `try/catch` et état `unavailable`, signalé sans afficher « aucune alerte » |
| Majeur | Une alerte qui se ferme puis se rouvre renvoyait un e-mail à chaque fois | La nouvelle alerte hérite d'une notification de moins de 24 h ; test |
| Mineur | Une aggravation (attention → critique) ne déclenchait pas de nouvel e-mail | `notified_at` remis à zéro lors d'une aggravation ; test |
| Mineur | Conteneur en démarrage ou sans healthcheck compté comme « en panne » | État `null` (inconnu) pour `starting` et `none` |
| Mineur | `pg_dump` et `pg_restore` sans limite de durée | `timeout 900` |
| Mineur | Liste de tables vide acceptée | Échec si aucune table, ou si aucune table n'a pu être vérifiée |
| Mineur | Mémoire du conteneur jetable : le swap n'était pas borné | `--memory-swap 512m`, `maintenance_work_mem=32MB` |
| Mineur | Requête d'état des tâches, avec sous-requêtes corrélées | `LEFT JOIN` + `GROUP BY`, dans la surveillance et dans la page d'administration |
| Nit | Planification affichée sans fuseau horaire | Libellé « Planification (UTC) » |
| Nit | Deux façons différentes de dire si les e-mails sont configurés | Les deux réutilisent `alertRecipients()` |
| Nit | Une archive de journaux vide était créée si `docker logs` échouait | Fichier temporaire, conservé seulement s'il n'est pas vide |
| Nit | Le test de restauration tombait en même temps qu'une autre tâche | Déplacé à 03:40 UTC le dimanche |

## Relecture ciblée des correctifs

Verdict : approuvé sous réserve, sans bloquant. Les six points relevés sont corrigés.

| Gravité | Constat | Correctif |
|---|---|---|
| Majeur | Une mesure qui oscille autour d'un seuil critique (disque à 89-91 %) aurait renvoyé un e-mail à chaque remontée | Une alerte ouverte ne redescend jamais de critique à attention ; test |
| Mineur | `restore_test_missing` dès le déploiement, avant le premier dimanche | Référence = début du suivi si aucun test n'a encore eu lieu ; test |
| Mineur | `spatial_ref_sys` (fournie par PostGIS) pouvait différer entre RDS et l'image | Exclue du comptage des lignes |
| Mineur | Un antislash dans le mot de passe aurait été mal décodé | Antislashs protégés avant le décodage `%XX` |
| Mineur | `postgres://u:p@ss@hôte` laissait voir la fin du mot de passe | Masquage jusqu'au dernier `@` ; test |
| Mineur | Image supprimée par le nettoyage du déploiement : un registre injoignable aurait déclenché « test échoué » | Dans ce cas, le statut n'est pas modifié (test non effectué) ; l'alerte « aucun test depuis 8 jours » prend le relais |

Notes gardées en l'état :
- l'e-mail de résolution n'est envoyé que si une autre alerte est notifiée au même passage ; la console reste la référence ;
- en cas d'échec du `COMMIT` après l'envoi, la clé d'idempotence de Resend évite le doublon.

## Vérifications

- `tsc` et ESLint : aucune erreur.
- Tests unitaires et d'intégration : 227/227, dont 21 pour l'observabilité.
- Scripts de déploiement : 28/28.
- E2E de la page Monitoring (`tests/e2e/ops-monitoring.mjs`) : 11/11.
- Le test de restauration et la sonde ne s'exécutent que sur l'EC2. Ils sont contrôlés en production après le déploiement (voir `observabilite.md` § 6).
