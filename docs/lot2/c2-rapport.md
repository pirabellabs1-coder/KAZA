# Lot 2 — C2 : recherches enregistrées et alertes — rapport

**État au 02/12/2026 :** implémenté et testé en local. Rien n'est déployé : la mise en production attend l'autorisation du fondateur.

Références : plan de phase B (§ C2) et cahier des charges Document 1, § 6. Le Document 2 confirme que les alertes de base restent gratuites pour les chercheurs.

## 1. État initial constaté

| Élément | Avant C2 |
|---|---|
| Table `saved_searches` (migration 00027) | Présente. Critères libres, sans empreinte, doublons possibles selon l'ordre des paramètres. |
| Bouton « Alerte » | Enregistrait une ligne `is_alert`, mais **aucune alerte n'était jamais envoyée**. Le texte provisoire de C1 disait « Recherche enregistrée ». |
| Critères enregistrés | Partiels : ni salles de bain, ni équipements, ni type d'offre, ni surface. Ville stockée par son nom, relance incomplète. |
| Préférence « alertes » | Absente. |
| Désinscription | Absente. |
| Production | 1 recherche enregistrée (une alerte, créée avant C2). Migration 00082 non appliquée. |

## 2. Ce qui a été livré

| Sujet | Après C2 | Fichiers |
|---|---|---|
| Critères canoniques | Tous les filtres de C1, avec les identifiants (pays, ville, quartiers). La présentation est exclue (tri, vue, page, carte). Clés et listes triées, empreinte sha256. Les anciennes lignes sont relues : ville par son nom, types joints par des virgules. | `src/lib/search/criteria.ts` |
| Un seul moteur de filtres | La page `/search` et la tâche d'alertes utilisent la même correspondance critères → filtres, et la même requête `buildWhere`. | `src/lib/search/filters.ts`, `src/lib/queries/property-search.ts` |
| Enregistrement sans doublon | Index unique `(user_id, criteria_hash)`, double clic compris. « Alerte » sur une recherche existante l'active, jamais l'inverse. Les entrées du navigateur sont assainies, puis relues par `parseSearchParams`. | `src/actions/saved-searches.ts`, migration 00082 |
| Mes recherches | Libellé lisible, relance exacte. Nouvelles actions « Activer / Désactiver l'alerte ». Suppression inchangée. | `saved-search-list.tsx` |
| Message du bouton | « Alerte créée : vous recevrez un récapitulatif quotidien des nouvelles annonces correspondantes » | `search-save-actions.tsx` |
| Tâche quotidienne | `/api/cron/search-alerts`, 7 h 30 UTC, soit 8 h 30 à Cotonou. Détails au § 3. | `src/lib/alerts/digest.ts`, route cron, `infra/aws/server/deploy.sh` |
| E-mail | Titre, quartier, ville, prix et lien vers la fiche publique, 20 annonces au plus. Jamais d'adresse exacte ni de coordonnées. En-têtes `List-Unsubscribe` et `List-Unsubscribe-Post`. | `digest.ts`, `resend.ts` (en-têtes facultatifs) |
| Notification interne | Type `system`, `metadata.kind = search_alert`, créée une seule fois par récapitulatif. | `digest.ts` |
| Préférence | Catégorie « Alertes de recherche » dans les préférences, distincte du marketing. Si l'utilisateur coupe l'e-mail, seule la notification interne lui parvient. | `notifications-client.tsx` |
| Désinscription | Lien signé (HMAC, comparaison en temps constant), utilisable sans connexion. Elle coupe **uniquement** les e-mails d'alerte. Détails au § 3. | `src/lib/alerts/*`, `src/app/(main)/alertes/desinscription/*`, `src/app/api/alerts/unsubscribe/route.ts` |
| Sans secret configuré | Aucun e-mail d'alerte n'est envoyé (aucun lien de désinscription possible). Les notifications internes partent quand même. | `unsubscribe.ts` |

## 3. Fonctionnement de la tâche quotidienne et de la désinscription

**À chaque passage, la tâche quotidienne :**
- cherche, pour chaque alerte, les annonces publiques validées depuis la fin de la fenêtre précédente ;
- enregistre les correspondances sans doublon ;
- n'avance la fenêtre qu'après succès ;
- envoie au plus un récapitulatif par utilisateur et par jour ;
- revérifie avant l'envoi que chaque annonce est toujours publique ;
- ne marque une correspondance comme envoyée qu'après succès. En cas d'échec, elle compte la tentative et note l'erreur, avec 5 tentatives au plus.

Elle journalise à chaque passage les volumes traités et la durée, sans aucune donnée personnelle.

**Désinscription :**
- le lien de l'e-mail ouvre une page de confirmation par bouton, pour qu'un antivirus qui ouvre les liens ne désinscrive pas l'utilisateur à sa place ;
- la désinscription « en un clic » des messageries fonctionne en POST uniquement ;
- un GET est renvoyé vers la page de confirmation, sans effet.

## 4. Migration 00082

- **Ce qu'elle crée :** une colonne `saved_searches.criteria_hash` (nullable), un index unique partiel, et une table `saved_search_matches`. Une politique RLS permet à l'utilisateur de lire seulement les correspondances de ses propres recherches. Aucune écriture n'est ouverte aux utilisateurs.
- **Données :** aucune donnée existante n'est modifiée. La ligne de production garde une empreinte nulle et reste lisible.
- **Rejouable :** `IF NOT EXISTS` partout. Testée deux fois de suite en local, sans erreur.
- **Retour arrière :** `DROP TABLE saved_search_matches`, `DROP INDEX saved_searches_user_criteria_uidx` et `ALTER TABLE saved_searches DROP COLUMN criteria_hash`. Un instantané préalable sera pris.

## 5. Tests

| Suite | Résultat |
|---|---|
| `tests/search/criteria.test.ts` : empreinte identique malgré l'ordre, les alias et la présentation ; aller-retour de relance ; anciennes lignes ; critères corrompus | 7/7 |
| `tests/alerts/unsubscribe.test.ts` : jeton valide, refusé (autre compte, jeton modifié, valeurs mal formées), sans secret | 4/4 |
| `tests/alerts/digest.test.ts` (base locale), voir le détail ci-dessous | 10/10 |
| `tests/e2e/search-alerts.mjs` (navigateur), voir le détail ci-dessous | 15/15 |
| Non-régression : `params` (C1) 25, `query` (C1) 15, `visibility` (C0) 41, finance 11 + 3 | toutes réussies |
| `tsc` et ESLint | 0 erreur |

Ce que vérifie `tests/alerts/digest.test.ts` :
- seule l'annonce nouvelle de la ville correspond ;
- une annonce ancienne, d'une autre ville ou masquée est exclue ;
- l'e-mail part si l'utilisateur l'accepte, sinon seule la notification interne est créée ;
- un second passage ne produit aucun doublon ;
- une annonce retirée avant l'envoi n'est jamais envoyée ;
- un seul récapitulatif part par jour ;
- un compte ne voit pas les recherches ni les correspondances d'un autre, et ne peut pas en écrire ;
- l'index unique bloque les doublons.

Ce que vérifie `tests/e2e/search-alerts.mjs` :
- création de l'alerte avec le message exact ;
- aucun doublon, même avec les critères dans un autre ordre ;
- relance exacte depuis « Mes recherches » ;
- désactivation puis réactivation de l'alerte ;
- préférence visible dans les paramètres ;
- lien invalide refusé ;
- ouvrir le lien ne désinscrit pas ;
- confirmation qui coupe seulement l'e-mail ;
- désinscription en un clic : GET 303, POST invalide 400, POST valide 200.

## 6. Relecture indépendante (agent `code-reviewer`)

Verdict : « Approuvé sous réserve ». Aucun point bloquant. Sécurité conforme :
- jeton HMAC comparé en temps constant ;
- désinscription en un clic par POST uniquement, donc sans risque de requête forgée ;
- aucun accès possible entre comptes ;
- requêtes SQL paramétrées ;
- e-mails échappés.

| # | Constat | Suite donnée |
|---|---|---|
| M1 | Double e-mail possible si la notification interne échouait après un envoi réussi | Corrigé : correspondances marquées envoyées dès que l'e-mail est parti, avant la notification. Une erreur ensuite est seulement journalisée. |
| M2 | Une alerte créée avant C2 aurait envoyé tout l'historique au premier passage. C'est le cas de la ligne existante en production. | Corrigé : une alerte jamais traitée démarre sa fenêtre au premier passage, sans rien envoyer. Testé. |
| M3 | La désinscription en un clic par GET redirigeait vers l'adresse interne du conteneur, derrière Caddy | Corrigé : redirection vers l'origine publique. Le test e2e contrôle l'en-tête `Location`. |
| M4 | Filtre « Annonces mises en avant » : la liste des boosts était lue avec les droits de l'utilisateur, donc vide. Le défaut existait déjà sur `/search`. | Corrigé : lecture des identifiants d'annonces sponsorisées par le pool serveur. Seuls les identifiants sont lus. Testé. |
| m | Réactiver une alerte déjà active déplaçait sa fenêtre | Corrigé : ne change que si l'état diffère. |
| m | Correspondances en attente d'une alerte désactivée | Corrigé : supprimées. |
| m | Deux exécutions simultanées possibles | Corrigé : verrou consultatif. |
| m | Après 5 échecs d'e-mail, l'utilisateur n'était jamais prévenu | Corrigé : au dernier essai, il reçoit la notification interne seule. |
| m | Plafond de 200 annonces par alerte non signalé | Corrigé : un message est journalisé quand le plafond est atteint. |
| m | Une validation en cours d'écriture pouvait tomber hors fenêtre | Corrigé : la fenêtre se ferme 5 minutes avant le passage. |
| m | Anciennes lignes sans empreinte | Non traité : une seule ligne en production. Documenté au § 7. |

Tests après corrections :
- `tests/alerts/digest.test.ts` : **10/10**. Nouveaux cas : ancienne alerte, fenêtre décalée, filtre « mises en avant », isolation entre comptes.
- `tests/e2e/search-alerts.mjs` : **15/15**.
- Suites sur base lancées en série : **73/73**. Lancées en parallèle sur la même base, un test de pagination C1 a échoué une fois. Il passe seul (deux fois sur deux) et en série.

## 7. Limites et points ouverts

- **Livraison réelle des e-mails :** non prouvée. Elle dépend du chantier Resend (Document 1, § 5.1 : domaine, DNS, réception réelle). Sans clé Resend, les envois sont seulement journalisés.
- **Statut « livré / rejeté » :** non suivi. Il faudra les webhooks Resend, prévus au § 5.1.
- **Notification push :** la préférence existe dans l'écran, mais la tâche n'envoie pas de push.
- **Recherche de production créée avant C2 :** son empreinte reste nulle, donc elle n'est pas protégée contre un doublon. Elle disparaîtra si l'utilisateur la supprime ou l'enregistre à nouveau.
- **Fuseau horaire du serveur :** l'horaire du cron suppose que le serveur est en UTC (Amazon Linux par défaut). À vérifier au déploiement.

## 8. Mise en production (sur autorisation)

1. Créer le paramètre SSM `/kaza/prod/ALERTS_UNSUBSCRIBE_SECRET` (SecureString, 32 octets aléatoires), en accord avec le fondateur. Sans lui, aucun e-mail d'alerte n'est envoyé.
2. Prendre l'instantané `kaza-db-avant-c2-AAAAMMJJ`.
3. Commiter, pousser, puis lancer `deploy-from-local.sh`. Le script applique la migration 00082 et installe le cron.
4. Contrôles après mise en ligne :
   - image en bonne santé ;
   - migration 00082 tracée ;
   - ligne `search-alerts` présente dans `/etc/cron.d/kaza` ;
   - `/api/cron/search-alerts` sans jeton répond 401 ;
   - un appel autorisé renvoie un bilan ;
   - `/alertes/desinscription` avec un lien invalide affiche « n'est pas valide » ;
   - non-régression C1 : `/search`, `/properties` en 308, bornes inversées.
