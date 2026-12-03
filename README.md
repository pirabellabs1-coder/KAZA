# KAZA

> La plus grande plateforme d'immobilier en Afrique. Bénin → Afrique de l'Ouest.

KAZA connecte directement **propriétaires**, **locataires** et **étudiants en colocation** : annonces vérifiées, vérification d'identité obligatoire, paiements Mobile Money sécurisés via escrow, contrats numériques signés électroniquement.

## Stack technique

- **Frontend** — Next.js 16 (App Router, RSC, Server Actions), React 19, TypeScript strict
- **Style** — Tailwind CSS v4 + shadcn/ui + radix-ui, mode clair uniquement
- **Base de données** — AWS RDS PostgreSQL 17 + PostGIS (RLS conservé)
- **Authentification** — AWS Cognito (mot de passe + TOTP 2FA), session en cookies httpOnly
- **Fichiers** — AWS S3 (privé) + CloudFront pour les médias publics
- **Paiements** — FeexPay (principal) + Kkiapay — Mobile Money + cartes
- **SMS** — Twilio (OTP vérification identité) · **Email** — Resend
- **Hébergement** — AWS eu-north-1 : EC2 (Docker + Caddy HTTPS), ECR, SSM Parameter Store

Aucun serveur backend séparé. Toute la logique serveur vit dans :
- Server Actions Next.js (mutations + auth + paiements)
- Route Handlers Next.js (webhooks paiement, crons)
- Postgres RLS (autorisation au niveau ligne)

### Accès aux données
`src/lib/db/` expose un client à l'API identique à supabase-js
(`from().select().eq()…`, `auth.getUser()`, `storage.from().upload()`), implémenté
sur node-postgres, Cognito et S3 :
- `createClient()` (`src/lib/db/server.ts`) — client lié à l'utilisateur connecté :
  chaque requête s'exécute en `SET LOCAL ROLE authenticated` avec son identifiant
  Cognito, donc **les policies RLS s'appliquent** ;
- `createAdminClient()` (`src/lib/db/admin.ts`) — contourne le RLS (webhooks, crons) ;
- `src/proxy.ts` — rafraîchissement de session, mode maintenance, contrôle des rôles.

## Démarrer en local

```bash
# 1. Installer
npm install

# 2. Base locale (Postgres 17 + PostGIS) + migrations + données de démo
docker run -d --name kaza-pg -e POSTGRES_PASSWORD=kazalocal -e POSTGRES_DB=kaza   -p 54329:5432 postgis/postgis:17-3.5
DATABASE_URL=postgres://postgres:kazalocal@localhost:54329/kaza SEED=1 ./infra/aws/migrate.sh

# 3. Environnement : copier puis compléter (Cognito / S3 depuis SSM /kaza/prod/*)
cp .env.example .env.local

# 4. Lancer
npm run dev   # → http://localhost:3001
```

### Tests
```bash
npx tsx --test tests/db/query-builder.test.ts     # client de données (Postgres local)
npx tsx tests/db/schema-drift.ts                   # colonnes du code absentes du schéma
node --conditions=react-server --import tsx tests/db/storage.smoke.ts   # S3 réel
```

## Déploiement AWS

- `infra/aws/provision.sh` — crée/réutilise toute l'infrastructure (idempotent).
- `infra/aws/deploy-from-local.sh` — build de l'image sur CodeBuild, migrations RDS,
  redémarrage sur l'EC2 via SSM.
- `.github/workflows/deploy.yml` — même chose automatiquement à chaque push sur `main`
  (authentification OIDC, aucune clé stockée dans GitHub).
- Secrets : SSM Parameter Store `/kaza/prod/*` (jamais dans le dépôt).

## Structure du projet

```
src/
├── app/                       # Next.js App Router
│   ├── (auth)/                # Pages login/signup/forgot-password (layout minimal)
│   ├── (main)/                # Pages publiques (navbar + footer)
│   ├── (dashboard)/           # Espace authentifié (sidebar + header)
│   ├── (admin)/               # Espace admin (sidebar admin)
│   └── api/webhooks/          # Webhooks FedaPay, Kkiapay
├── actions/                   # Server Actions (mutations 'use server')
├── components/
│   ├── ui/                    # shadcn/ui primitives
│   ├── layout/                # navbar, footer, sidebar, bottom-nav
│   ├── property/              # cards, gallery, filters, virtual-tour
│   ├── messaging/             # bubble, input, conversation
│   ├── payments/              # method-selector, summary, escrow-timeline
│   ├── contracts/             # status-badge
│   ├── reviews/               # form, list, summary
│   ├── student/               # expense-card, split-summary, roommate-card
│   ├── admin/                 # sidebar admin, data-table, header
│   ├── marketing/             # section-hero, cta-banner, legal-toc
│   └── shared/                # empty-state, otp-input, cookie-banner, install-prompt
├── hooks/                     # useSwipe, useExpenseSplit…
├── lib/
│   ├── db/                    # client de données (RDS), stockage S3, requêtes
│   ├── auth/                  # Cognito, OTP email, utilisateur courant
│   ├── payments/              # fedapay, kkiapay, types, façade
│   ├── notifications/         # fcm, resend, dispatch, templates
│   ├── pdf/                   # contract-builder
│   └── sms/                   # twilio
├── types/                     # supabase.ts, properties.ts, users.ts, payments.ts
├── validators/                # zod schemas

supabase/
├── migrations/                # 00000 (compat AWS) → 00072, appliquées par infra/aws/migrate.sh
└── seed.sql                   # données de démo (local)

src/proxy.ts                   # Session Cognito + RBAC + maintenance
infra/aws/                     # provisionnement, déploiement, fichiers serveur

.team/                         # Documentation collaborative (équipe virtuelle, war room)
```

## Espaces utilisateurs

| Espace | Route | Rôles autorisés |
|---|---|---|
| Public | `/`, `/search`, `/properties/[id]`, `/student-living`, `/about`, `/pricing`, `/faq`, `/how-it-works`, `/contact`, `/carrieres`, `/legal/*` | Tous |
| Auth | `/login`, `/signup`, `/forgot-password` | Non connectés |
| Locataire | `/tenant/*` | TENANT, ADMIN |
| Propriétaire | `/owner/*` | OWNER, ADMIN |
| Étudiant | `/student/*` | STUDENT, ADMIN |
| Transverse connecté | `/dashboard`, `/profile`, `/settings`, `/messages`, `/notifications`, `/verify-identity`, `/contracts` | Tous connectés |
| Admin | `/admin/*` | ADMIN uniquement |

Le contrôle est appliqué dans `src/proxy.ts` (rôle du jeton Cognito, cache cookie 5 min, repli DB).

## Sécurité

- **Auth Cognito** : jetons en cookies httpOnly, 2FA TOTP, rôle non modifiable par l'utilisateur
- **RBAC** (`src/proxy.ts`) sur tous les préfixes protégés
- **RLS Postgres** sur toutes les tables (`auth.uid()` + rôle)
- **Webhooks paiement** : signature HMAC SHA-256 timing-safe (FedaPay + Kkiapay)
- **Contrats** : hash SHA-256 des signatures, jamais le PNG en clair en DB
- **OTP SMS** : hash + TTL 10 min + max 5 tentatives
- **Fichiers** : S3 privé ; seuls `avatars/` et `property-photos/` sont publics (CloudFront) ; pièces d'identité et contrats via URL signées de 10 min
- **Secrets** : SSM Parameter Store, jamais dans le dépôt ni exposés au navigateur

## Documentation

- [PRD](./PRD.md) — Spécifications produit complètes
- [Architecture](./ARCHITECTURE.md) — Décisions techniques, schémas
- [CLAUDE.md](./CLAUDE.md) — Instructions pour les agents IA
- [.team/](.team/) — Roster équipe virtuelle, journal et rapports par vague
- [.team/DEPLOY_CHECKLIST.md](.team/DEPLOY_CHECKLIST.md) — Checklist pré-production
- [openspec/](./openspec/) — Spec OpenSpec de la fondation MVP

## Scripts npm

```bash
npm run dev       # serveur de développement (port 3001)
npm run build     # build production
npm run start     # serve build production
npm run lint      # ESLint
```

## Contribution

Le projet est piloté par une équipe de 12 collaborateurs (cf. `.team/ROSTER.md`). Toute contribution passe par une PR revue par un autre membre. Les conventions sont décrites dans [CLAUDE.md](./CLAUDE.md).

## Licence

Propriétaire — KAZA SARL, Cotonou, Bénin. Tous droits réservés.
