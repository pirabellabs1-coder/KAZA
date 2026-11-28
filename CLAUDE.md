# CLAUDE.md - KAZA

## Apercu du Projet

KAZA est la plus grande plateforme d'immobilier en Afrique, transformant le marche du logement africain par la numerisation complete du processus de location. La plateforme connecte directement proprietaires, locataires et etudiants (colocation) en commencant par le Benin puis en s'etendant a toute l'Afrique de l'Ouest.

Trois espaces utilisateurs :
- **Proprietaires** : publication d'annonces, gestion des visites, paiements, contrats
- **Locataires** : recherche de proprietes, messagerie, paiements, favoris
- **Etudiants** : colocations, recherche de colocataires, frais partages

## Architecture Globale

- **Frontend** : Next.js 16 (App Router, React Server Components, Server Actions)
- **Styling** : Tailwind CSS v4 + shadcn/ui
- **Hébergement** : AWS eu-north-1 (Stockholm) — EC2 + Docker + Caddy, image sur ECR
- **Base de données** : AWS RDS PostgreSQL 17 + PostGIS ; migrations dans `supabase/migrations/` appliquées par `infra/aws/migrate.sh`
- **Auth** : AWS Cognito (`src/lib/auth/cognito.ts`), cookies httpOnly, 2FA TOTP
- **Fichiers** : AWS S3 + CloudFront (`src/lib/db/storage.ts`)
- **Secrets** : SSM Parameter Store `/kaza/prod/*`
- **Paiements** : FeexPay + Kkiapay - Mobile Money
- **SMS/OTP** : Twilio · **Emails** : Resend

Accès aux données : `src/lib/db/` expose une API identique à supabase-js
(`createClient()` = utilisateur courant, RLS appliqué via `SET LOCAL ROLE authenticated` ;
`createAdminClient()` = contourne le RLS, réservé aux webhooks/crons/admin).
Ne pas réintroduire `@supabase/*`. Le temps réel est fait par polling (`src/actions/live-updates.ts`).
Le proxy Next 16 est dans `src/proxy.ts` (session, maintenance, RBAC).

Toute la logique serveur vit dans :
- Next.js Server Actions (mutations)
- Next.js Route Handlers (webhooks, crons appelés depuis l'EC2)
- Postgres RLS (autorisation au niveau de la base de donnees)

## Style Visuel

- Interface claire et minimaliste
- Pas de mode sombre pour le MVP
- Palette principale : Navy Blue (#1A3A52), Accent Blue (#1976D2), Accent Green (#4CAF50)
- Typographie : Inter (primaire), Poppins (accent)
- Mobile-first responsive design

## Contraintes et Politiques

- NE JAMAIS exposer les cles API au client (DATABASE_URL, FEEXPAY_API_KEY, etc. sont cote serveur uniquement)
- Toutes les variables sensibles doivent etre dans `.env.local` (jamais commit)
- Les variables prefixees `NEXT_PUBLIC_` sont les seules accessibles cote client
- Utiliser le RLS Postgres pour la securite au niveau de la base de donnees
- Verifier la signature HMAC sur tous les webhooks (FedaPay, Twilio)

## Dependances

- Preferer les composants existants de shadcn/ui plutot que d'ajouter de nouvelles bibliotheques UI
- Utiliser React Hook Form + Zod pour la validation des formulaires
- Utiliser Zustand pour le state management client (leger)
- Utiliser next-intl pour l'internationalisation
- Utiliser @react-pdf/renderer pour la generation de contrats PDF

## Tests Interface Graphique

A la fin de chaque developpement qui implique l'interface graphique :
- Tester avec playwright-skill
- L'interface doit etre responsive (mobile, tablette, desktop)
- L'interface doit etre fonctionnelle (navigation, interactions, formulaires)
- L'interface doit repondre au besoin developpe (conformite avec les specs)

## Documentation

- [PRD - Product Requirements Document](./PRD.md) : specifications completes du produit, ecrans, flux de paiement, roadmap MVP/V1/V2
- [Architecture Technique](./ARCHITECTURE.md) : decisions techniques, stack complet, structure du projet, schemas de base de donnees, deploiement

## Context7

Utiliser toujours Context7 (outils MCP) pour :
- La generation de code
- Les etapes de configuration ou d'installation
- La documentation de bibliotheque/API

Cela signifie utiliser automatiquement les outils MCP Context7 pour resoudre l'identifiant de bibliotheque et obtenir la documentation de bibliotheque sans demande explicite de l'utilisateur.

## Langue

Toutes les specifications doivent etre redigees en francais, y compris les specs OpenSpec (sections Purpose et Scenarios). Seuls les titres de Requirements doivent rester en anglais avec les mots-cles SHALL/MUST pour la validation OpenSpec.
