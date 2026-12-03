# Lot 2 — C4 : anti-fraude et modération — rapport

État au 03/12/2026 : implémenté, testé et relu. Références : plan de phase B § C4 et Document 1 § 8.

## 1. État initial constaté

| Élément | Avant C4 |
|---|---|
| Moteur d'analyse (`src/lib/verification/run.ts`) | Présent : photos, vidéo, GPS, retouche, médias réutilisés, IA facultative. Seulement visible sur la fiche admin détaillée. |
| **File de modération** | **Défaut bloquant : impossible de valider ou de rejeter depuis l'interface.** Les boutons « Approuver » et « Rejeter » des cartes ne faisaient qu'un rechargement de page. Le bouton « Approuver et publier » de la fenêtre de vérification n'était relié à rien. Le seul composant qui fonctionnait (`properties-table.tsx`) n'était affiché nulle part. |
| Annonce « suspecte » | Validable sans aucune confirmation, et par « Masquer puis Réafficher ». |
| Analyse | Jamais pour une annonce sans photo, et jamais refaite après une modification. |
| Signaux texte, adresse, téléphone, prix, rythme, compte | Absents. |
| E-mail au propriétaire (validation, rejet) | Adresse fournie par le navigateur. |

## 2. Livré

- **Six signaux non visuels** (`src/lib/verification/signals.ts`), ajoutés au moteur existant avec le même score et la même table. Aucun service payant.

  | Signal | Niveau |
  |---|---|
  | Description quasi identique à celle d'un autre compte (trigrammes ; l'ancienneté de chaque annonce est indiquée) | ≥ 0,90 « danger », ≥ 0,80 « à vérifier » |
  | Même adresse précise chez un autre propriétaire (adresse avec un numéro, accents ignorés, pas un simple quartier) | à vérifier |
  | Numéro de téléphone présent chez d'autres comptes (comparé numéro par numéro) | à vérifier |
  | Prix hors de [médiane ÷ 3 ; médiane × 3], avec au moins 5 annonces publiques comparables | à vérifier |
  | Plus de 5 annonces créées en 24 heures par le même compte | à vérifier |
  | Compte de moins de 7 jours, identité non vérifiée | à vérifier |

- **Version des règles** (`rules_version`, migration 00084). Si les contrôles complémentaires échouent, la version reste vide, ce qui impose la confirmation.
- **Tâche d'analyse** : elle traite toutes les annonces en attente, avec ou sans photo. Elle analyse à nouveau une annonce modifiée (texte, photo ou vidéo) ou analysée avec d'anciennes règles, au plus une fois toutes les 6 heures pour ces dernières : jamais en boucle.
- **Règle unique de confirmation** (`requiresModeratorConfirmation`), appliquée côté serveur par la validation et par le réaffichage. Le modérateur doit confirmer explicitement si l'analyse est :
  - absente, en cours ou en échec ;
  - faite avec d'anciennes règles ;
  - périmée (annonce, photos ou vidéo modifiées depuis) ;
  - ou « suspecte ».

  Aucun rejet automatique : le modérateur décide toujours.
- **File de modération** :
  - **cartes** : badge de score et de verdict (« Aucun signal », « À vérifier », « Suspecte », « Analyse à refaire », « Analyse indisponible ») ;
  - **filtre « Suspectes »** ;
  - **validation** : boutons « Valider » et « Rejeter » réels, avec une fenêtre qui affiche les motifs et une case de confirmation quand elle est exigée ;
  - **rejet** : motif obligatoire ;
  - **fiche admin** : mêmes actions, pour les annonces en attente seulement.
- **Réaffichage** : il exige la même confirmation. Une annonce en attente ou en brouillon ne peut plus être publiée par « Masquer puis Réafficher ».
- **Journal d'audit** : il inscrit le score, le verdict, l'état de l'analyse (à jour ou périmée), la version des règles, la confirmation et son motif.
- **E-mails de validation et de rejet** : l'adresse du propriétaire est lue en base.
- **Visibilité** : score et motifs restent réservés à l'administration, côté serveur ; le propriétaire et le public ne les voient jamais.
- **Code mort supprimé** : `property-review-modal.tsx` et `properties-table.tsx`.
- **Déploiement** (`infra/aws/deploy-from-local.sh`) : le code et les migrations sont maintenant pris dans le commit (`git archive`), jamais dans le dossier de travail. Voir le § 4.

## 3. Tests

| Suite | Résultat |
|---|---|
| `tests/verification/signals.test.ts` : chaque signal, accents, adresse vague, même propriétaire, nombres voisins | 13/13 |
| `tests/verification/moderation-guard.test.ts` : règle de confirmation (suspecte, absente, échec, en cours, anciennes règles, version vide, texte modifié, photo ajoutée) | 6/6 |
| `tests/e2e/moderation-c4.mjs` : score dans la file, filtre, motifs, publication bloquée sans case cochée, publication après confirmation, journal, fraîcheur, validation simple, rejet | 10/10 |
| Non-régression (C0, C1, C2, C3, finance), en série | toutes réussies |

## 4. Incident de déploiement (02/12)

- **Ce qui s'est passé :** la migration 00084 a été créée sur le poste pendant le déploiement de C3. Le script assemblait les migrations depuis le dossier de travail : il l'a emportée et appliquée en production.
- **Impact :** une colonne vide ajoutée (`rules_version`), un index qui existait déjà. Aucune donnée modifiée, et le code de l'application était bien celui de C3.
- **Correction :** le script prend désormais le code et les migrations dans le commit (`git archive "$COMMIT"`).

## 5. Points à valider par le fondateur

- **Auto-approbation :** quand le réglage `platform_settings.moderation.autoApprove` est actif, un propriétaire vérifié publie directement, sans analyse ni confirmation (comportement existant, migration 00078).
- **Relances d'analyse :** le propriétaire peut relancer l'analyse de son annonce, une fois toutes les 15 minutes. La dernière analyse fait foi.
- **Taille de la file :** la file de modération affiche les 50 annonces en attente les plus anciennes ; le compteur « Suspectes » porte sur ces 50.
