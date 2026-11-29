# Lot 2 — Recherche et offre : audit de l'existant (phase A)

29 novembre 2026. Aucun code modifié pendant cette phase.

Méthode : lecture du code (routes, requêtes, migrations, actions, tâches planifiées, tests) et mesures réelles sur la version locale (257 annonces disponibles). Chaque constat marqué « mesuré » a été reproduit ; les autres viennent de la lecture du code.

## Synthèse

| Fonction | État | En une phrase |
|---|---|---|
| Filtres de recherche | Défectueux | La plupart des filtres existent dans la requête, mais plusieurs chemins de l'interface les perdent ou les cassent. |
| Comptage et pagination | Opérationnel, à fiabiliser | Comptage et pagination côté serveur, cohérents ; quelques cas limites et compteurs annexes divergents. |
| Visibilité des annonces | Défectueux (P0) | Une annonce en attente de modération s'affiche par son adresse directe. |
| Recherches enregistrées | Partiel | Enregistrer, lister, supprimer : oui. Relancer une recherche perd la ville. |
| Alertes | Absent, avec fausse promesse | Aucune alerte n'est jamais envoyée ; le bouton annonce pourtant « vous serez notifié ». |
| Confirmation de disponibilité | Partiel | Rappel à 14 jours, retrait à 30 jours. Pas d'historique des confirmations, pas d'état « à confirmer ». |
| Anti-fraude à la soumission | Partiel | Analyse des photos et vidéos existante, mais invisible dans la file de modération ; aucun contrôle de doublon texte, adresse, téléphone. |
| Import d'annonces | Absent | Seule l'API crée une annonce à la fois. |

## 1. Recherche : filtres

Architecture : `/search` (`src/app/(main)/search/page.tsx`) lit tous les filtres dans l'URL, puis `src/lib/queries/property-search.ts` (`buildWhere`) construit une requête SQL unique, partagée par la liste, le comptage et la carte.

| Filtre | État | Constat |
|---|---|---|
| Pays, ville | Défectueux (mesuré) | Le formulaire latéral envoie `country` et `city` deux fois (champ caché + liste). Résultat : « Appliquer les filtres » supprime pays, ville et quartier. Cotonou : 155 résultats par lien, 257 (tout) après le formulaire. |
| Quartier (multiple) | Partiel | Fonctionne par lien ; cassé après le formulaire (dépend de la ville). Les annonces sans quartier renseigné ne sont jamais trouvées. |
| Texte libre `q` | Défectueux (mesuré) | Ignoré dès qu'une ville est choisie : les liens « quartiers » des pages ville affichent toute la ville (155 au lieu d'environ 51 pour Fidjrossè). |
| Type de bien | Défectueux (mesuré) | Cocher deux types donne 0 résultat (attendu 131 pour appartement + maison). Le type courant n'est pas pré-coché. Colocation (`SHARED_ROOM`) absent de l'interface ; `type=colocation` ne trouve rien. |
| Location / vente | Opérationnel | |
| Prix min / max | Partiel (mesuré) | Min > max : 0 résultat sans explication. Libellé « prix mensuel » alors que vente et location sont mélangées si le type d'offre n'est pas choisi. |
| Chambres | Partiel | Chaque pastille veut dire « n ou plus » mais seul « 5+ » l'indique ; valeur perdue par le formulaire latéral. |
| Salles de bain | Absent | Non proposé (affiché seulement sur les cartes). |
| Surface | Opérationnel | Pas de contrôle min > max. |
| Équipements | Partiel | Fonctionne ; le formulaire de modification d'annonce utilise d'autres libellés (« WiFi » au lieu de « Internet »…), ces annonces échappent aux filtres. |
| Mises en avant, visite 360°, vidéo, récentes | Opérationnel | « Récentes » se base sur la création, pas la validation. |
| Tri, vue, nombre par page | Opérationnel | Les tris par prix mélangent vente et location. |
| Zone de carte | Opérationnel | Marqueurs limités à 500. |
| Barre de recherche de l'accueil | Défectueux (mesuré) | `location` et `budget` ignorés : seule la catégorie est appliquée. |
| Recherche étudiante (`targets=etudiant`) | Ignoré | |

## 2. Comptage et pagination

- Total calculé côté serveur avec exactement les mêmes critères, pagination serveur par `LIMIT/OFFSET`, ordre stable : conforme.
- Page au-delà de la dernière : message dédié ; aucun résultat : état vide, avec ou sans filtres.
- Toute erreur SQL est affichée comme « aucun résultat », sans trace pour l'utilisateur.
- Les compteurs par pays et par ville (onglets, cartes) viennent d'une autre requête, qui charge toutes les annonces à chaque recherche et ne compte pas pareil : écarts possibles avec le total affiché.
- `/properties` : aucune pagination ni filtre, limité à 60 annonces, et le titre « N annonces disponibles » affiche donc au plus 60.
- Le formulaire latéral perd `q`, chambres, tri, vue, nombre par page et zone de carte.

## 3. Visibilité (règles du lot 1)

- **P0, mesuré** : la fiche `/properties/<id>` d'une annonce en attente de modération s'affiche (code 200, titre visible). Même chose pour brouillon, retirée, archivée. Les identifiants sont aléatoires, mais toute adresse partagée ou connue reste lisible.
- La recherche filtre sur le statut « disponible » mais ne vérifie pas `approved_at`. Plusieurs écritures faites avec les droits d'administration (fin de bail, annulation de réservation) remettent une annonce « disponible » sans passer par le garde-fou de la base : une annonce modifiée pendant une location pourrait ainsi revenir en ligne sans validation. Plausible, non observé.

## 4. Recherches enregistrées et alertes

- Table `saved_searches` (migration 00027) avec critères, indicateur d'alerte, fréquence ; accès limité au propriétaire du compte.
- Enregistrer, lister (`/tenant/saved`) et supprimer fonctionnent. Le contrôle de doublon dépend de l'ordre des clés et n'est pas garanti en base.
- Relancer une recherche enregistrée perd la ville (le nom est enregistré au lieu de l'identifiant attendu) ; quartier, équipements, surface et tri ne sont pas enregistrés.
- **Aucune alerte n'existe** : pas de tâche, pas de déclencheur, pas de table anti-doublon. Le message « Alerte créée — vous serez notifié… » est faux aujourd'hui.
- Préférences de notification : enregistrées (messages, visites, paiements, favoris, marketing) mais jamais lues par l'envoi ; aucune catégorie « alertes » ; aucun lien de désinscription dans les e-mails.

## 5. Confirmation de disponibilité

- Tâche quotidienne à 7 h (`src/lib/listings/freshness.ts`), testée : rappel au propriétaire à 14 jours sans confirmation (une fois par cycle), puis passage en « hors marché » à 30 jours. Rien n'est supprimé ; le propriétaire peut remettre l'annonce en ligne.
- Le propriétaire confirme depuis le menu de son annonce ; l'e-mail renvoie vers son espace (connexion requise, pas de lien de confirmation direct).
- Écarts au cahier des charges :
  - seule la dernière date est conservée : pas d'historique (qui, quand, résultat) ;
  - aucun état « à confirmer » entre 14 et 30 jours ; le retrait à 30 jours utilise le même statut qu'un retrait volontaire ;
  - **défaut** : la validation par la modération ne remet pas la date à zéro. Une annonce restée plus de 14 jours en attente reçoit un rappel dès le lendemain de sa validation ; plus de 30 jours, elle est retirée le lendemain.

## 6. Anti-fraude à la soumission

- Moteur existant (`src/lib/verification/run.ts`, migration 00075) : nombre de photos, photos en double, position GPS des médias contre l'adresse, logiciels de retouche, réutilisation de photos d'autres annonces. Score 0 à 100 et verdict (OK, à vérifier, suspect), détail lisible par l'administration seule.
- Lancé après la création par l'assistant et par la tâche planifiée (2 annonces toutes les 15 min).
- Écarts :
  - score et verdict absents de la file de modération (seulement sur la fiche détaillée) ;
  - aucun contrôle sur le texte, l'adresse, le téléphone, le prix, le rythme de publication ou l'ancienneté du compte ;
  - pas de nouvelle analyse après une modification qui renvoie l'annonce en modération ;
  - annonces sans photo (dont toutes celles créées par l'API) jamais analysées.

## 7. Import d'annonces

- Aucun import de fichier (CSV ou autre) ni import par lot.
- API v1 (`src/app/api/v1/properties/route.ts`) : une annonce par appel, créée en attente de modération, réservée en pratique aux agences (les propriétaires ne peuvent pas créer de clé). Pas d'identifiant externe (un nouvel essai crée un doublon), pas de ville ni quartier ni position, pas de photos, limite de débit enregistrée mais non appliquée.

## 8. Tests existants

- `tests/search/search_smoke.py` : 15 cas d'URL comparés à la base, pagination et tri. Ne passe jamais par les formulaires, d'où les défauts ci-dessus non détectés.
- `tests/e2e/search.spec.ts` : obsolète (attend des éléments qui n'existent plus).
- `tests/listings-freshness.test.ts` : à jour.
- Aucun test sur les alertes, l'anti-fraude à la création ou l'import.

## Décisions demandées avant la phase C

1. **Annonce non confirmée** : aujourd'hui elle est retirée automatiquement à 30 jours. Le cahier des charges interdit d'inventer une désactivation. Options :
   - A. garder le retrait à 30 jours (règle déjà en production), en le rendant identifiable (« retirée faute de confirmation ») ;
   - B. ne plus retirer : marquer « à confirmer » à 14 jours, visible dans l'espace du gestionnaire et de la modération, l'annonce restant en ligne ;
   - C. marquer « à confirmer » à 14 jours et la faire descendre dans le classement de la recherche, sans la retirer.
2. **Alertes** : canal et fréquence. Proposition : notification interne et e-mail, au plus un e-mail par jour regroupant les nouvelles annonces, catégorie « alertes » dans les préférences, lien de désinscription.
3. **Annonce suspecte** : proposition — afficher le score dans la file de modération et demander une confirmation explicite au modérateur pour valider une annonce « suspecte », sans aucun rejet automatique.
4. **Import** : fichier CSV dans l'espace agence et propriétaire, sans photos à l'import (ajoutées ensuite par annonce), annonces créées en attente de modération. Les propriétaires doivent-ils y avoir accès, ou seulement les agences ?
