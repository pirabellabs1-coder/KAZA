# Kaabo — Identité de marque

Version 1 — 29 novembre 2026. Ce guide fixe le logo, les couleurs, la typographie et le ton de Kaabo. Il s'applique au site, aux e-mails, aux réseaux sociaux et aux supports imprimés.

## 1. Idée de marque

**Kaabo** vient de « káàbọ̀ », « bienvenue » en yoruba. La marque fait une promesse simple : *on vous accueille, et on ne vous trompe pas*.

- **Signature** : Trouver son logement au Bénin, en confiance.
- **Version longue** : Trouver son logement. Explorer son environnement. Prendre la bonne décision.
- **Trois mots** : accueillant, fiable, clair.

Ce que Kaabo n'est pas : une marque tape-à-l'œil, un site « de luxe », une plateforme qui promet plus qu'elle ne fait. Tant qu'un service n'est pas en fonctionnement, on ne l'annonce pas.

## 2. Logo

Le logo est le **« K d'accueil »** : un K aux extrémités arrondies dans une tuile, avec un point vert. Le point vert se lit de deux façons : le logement repéré sur la carte, et la lumière allumée qui dit « bienvenue ».

| Fichier | Usage |
| --- | --- |
| `public/brand/kaabo-mark.svg` | Symbole seul, sur fond clair |
| `public/brand/kaabo-mark-white.svg` | Symbole seul, sur fond sombre ou sur photo |
| `public/brand/kaabo-mark-mono.svg` | Une seule couleur (tampon, gravure, fax) |
| `public/brand/kaabo-logo.svg` | Symbole + nom, sur fond clair |
| `public/brand/kaabo-logo-white.svg` | Symbole + nom, sur fond sombre |
| `public/brand/og-kaabo.png` | Image de partage (1200 × 630) : WhatsApp, Facebook, LinkedIn |
| `public/icons/icon-192.png`, `icon-512.png` | Icône d'application (téléphone) |
| `src/app/icon.svg`, `src/app/apple-icon.png` | Icône d'onglet du navigateur, iPhone |

Dans le code, on utilise toujours le composant `KaaboMark` (`src/components/brand/kaabo-logo.tsx`), jamais une lettre « K » tapée à la main.

**Règles**

- **Zone de protection** : laisser autour du logo un espace vide égal à la largeur du point vert × 2.
- **Taille minimale** : 16 px de côté pour le symbole ; 80 px de large pour le logo avec le nom.
- **Le nom** s'écrit « Kaabo » : majuscule initiale, jamais tout en capitales, jamais « KAABO Immo ».
- **Interdits** : déformer, incliner, changer les couleurs, retirer le point vert (sauf version une couleur), ajouter une ombre ou un contour, poser la version bleu nuit sur un fond sombre.

## 3. Couleurs

| Rôle | Nom | Code | Usage |
| --- | --- | --- | --- |
| Principale | Bleu nuit | `#1A3A52` | Logo, titres, boutons principaux, pied de page |
| Action | Bleu Kaabo | `#1976D2` | Liens, éléments cliquables, focus |
| Accent | Vert accueil | `#4CAF50` | Le point du logo, confirmations, « disponible », « vérifié » |
| Texte | Encre | `#111827` | Texte courant |
| Texte secondaire | Gris ardoise | `#6B7280` | Légendes, aides |
| Fond | Blanc | `#FFFFFF` | Fond des pages |
| Fond doux | Brume | `#F3F4F6` | Sections alternées, cartes |
| Alerte | Ambre | `#F59E0B` | Avertissements (ex. service pas encore activé) |
| Erreur | Rouge | `#DC2626` | Erreurs, actions irréversibles |

**Proportions** : environ 60 % de blanc et de brume, 30 % de bleu nuit, 10 % de bleu et de vert. Le vert reste rare : c'est lui qui signale la confiance.

**Lisibilité** (norme WCAG AA) :

- Bleu nuit sur blanc, et blanc sur bleu nuit : conforme pour tout texte.
- Bleu Kaabo sur blanc : conforme pour le texte courant.
- Vert accueil sur blanc : **non conforme pour du texte**. On l'utilise pour des pastilles, des icônes et des fonds, avec un texte bleu nuit ou blanc en gras de grande taille. Pour un texte vert, utiliser `#2E7D32`.

Pas de mode sombre pour l'instant.

## 4. Typographie

| Police | Usage | Graisses |
| --- | --- | --- |
| **Poppins** | Titres, nom « Kaabo », chiffres mis en avant | 600, 700 |
| **Inter** | Texte courant, formulaires, boutons | 400, 500, 600 |

- Texte courant : 16 px minimum sur téléphone, interligne 1,5.
- Titres : interligne serré (1,1 à 1,2), jamais tout en capitales sur plus de trois mots.
- Les prix s'écrivent avec une espace : « 85 000 FCFA / mois ».

## 5. Formes et images

- **Coins arrondis** : 8 px pour les boutons et champs, 16 à 24 px pour les cartes. La tuile du logo donne le ton.
- **Icônes** : trait simple, extrémités arrondies (jeu Lucide), comme le K.
- **Photos** : de vrais logements et de vrais quartiers du Bénin, en lumière naturelle. Jamais de photo de banque d'images pour illustrer une annonce : une annonce sans photo affiche l'image neutre « Photo non fournie ».
- **Cartes** : la position d'un logement est montrée comme une zone approximative, sauf accord du propriétaire.

## 6. Ton et écriture

On parle comme un conseiller honnête : simple, précis, chaleureux, sans jargon.

| À faire | À éviter |
| --- | --- |
| « Annonce contrôlée par notre équipe » | « 100 % sécurisé », « garanti » |
| « Position approximative » | Donner une précision qu'on n'a pas |
| « Disponibilité confirmée le 12 novembre » | « Disponible » sans date |
| « Pas encore disponible » | Annoncer un service qui n'est pas activé |
| Vouvoiement, phrases courtes | Superlatifs (« la plus grande », « n° 1 ») |
| Chiffres réels, avec leur date | Chiffres arrondis ou inventés |

**Badges de confiance** : un badge n'apparaît que si le contrôle correspondant a réellement eu lieu (identité vérifiée, annonce contrôlée, disponibilité confirmée).

**Rappel sécurité**, à répéter dans les messages et e-mails : ne versez jamais d'argent avant d'avoir visité le logement.

## 7. Réseaux sociaux et supports

- **Photo de profil** : `kaabo-mark.svg` (symbole seul), jamais le logo avec le nom, illisible en petit.
- **Bannière** : fond bleu nuit, signature en blanc, « en confiance » en vert clair `#8FD694`.
- **Signature d'e-mail** : logo 120 px de large, nom, fonction, immo-kaabo.com.
- **Impression** : bleu nuit en ton direct ou CMJN 82 / 55 / 35 / 45 (à faire valider par l'imprimeur sur épreuve) ; version une couleur pour le tampon.
