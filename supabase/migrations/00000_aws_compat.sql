-- =============================================================================
-- 00000 — Compatibilité AWS RDS (remplace les objets fournis par Supabase)
-- =============================================================================
-- KAZA tourne désormais sur PostgreSQL RDS + Cognito + S3. Les migrations
-- 00001 → 00070 ont été écrites pour Supabase : elles s'appuient sur
--   * le schéma `auth` (auth.uid(), table auth.users + trigger handle_new_user)
--   * les rôles `authenticated` / `anon`
--   * le schéma `storage` (buckets + objects avec policies)
-- Ce fichier recrée le strict nécessaire pour que ces migrations s'appliquent
-- SANS MODIFICATION, et que les 270 policies RLS restent la barrière de
-- sécurité :
--   * l'application ouvre une transaction, fait `SET LOCAL ROLE authenticated`
--     puis `set_config('request.jwt.claim.sub', <cognito sub>, true)` ;
--   * auth.uid() lit ce réglage — exactement comme sous Supabase.
-- Le schéma `storage` est un bouchon : les fichiers vivent dans S3 et leur
-- autorisation est faite côté application (src/lib/db/storage.ts).
-- Idempotent : peut être rejoué.
-- =============================================================================

-- 1. Rôles applicatifs (sans login) ------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN NOINHERIT;
  END IF;
END $$;

-- L'utilisateur de connexion (propriétaire des tables) doit pouvoir endosser
-- ces rôles via SET LOCAL ROLE.
DO $$
BEGIN
  EXECUTE format('GRANT authenticated TO %I', current_user);
  EXECUTE format('GRANT anon TO %I', current_user);
END $$;

-- 2. Schéma auth ---------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS auth;

-- Miroir minimal des utilisateurs Cognito. `id` = sub Cognito.
-- Les colonnes reprennent celles lues par public.handle_new_user().
CREATE TABLE IF NOT EXISTS auth.users (
  id                 UUID PRIMARY KEY,
  email              TEXT UNIQUE,
  phone              TEXT,
  raw_user_meta_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  email_confirmed_at TIMESTAMPTZ,
  banned_until       TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION auth.uid()
RETURNS UUID
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;

-- Compat : quelques bibliothèques/policies Supabase utilisent aussi ces deux-là.
CREATE OR REPLACE FUNCTION auth.role()
RETURNS TEXT
LANGUAGE sql
STABLE
AS $$
  SELECT CASE WHEN auth.uid() IS NULL THEN 'anon' ELSE 'authenticated' END
$$;

CREATE OR REPLACE FUNCTION auth.email()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = auth
AS $$
  SELECT email FROM auth.users WHERE id = auth.uid()
$$;

GRANT USAGE ON SCHEMA auth TO authenticated, anon;
GRANT EXECUTE ON FUNCTION auth.uid(), auth.role(), auth.email() TO authenticated, anon;
-- auth.users n'est PAS lisible par les rôles applicatifs (comme sous Supabase).

-- 3. Schéma storage (bouchon) ---------------------------------------------------
CREATE SCHEMA IF NOT EXISTS storage;

CREATE TABLE IF NOT EXISTS storage.buckets (
  id                 TEXT PRIMARY KEY,
  name               TEXT NOT NULL,
  public             BOOLEAN NOT NULL DEFAULT FALSE,
  file_size_limit    BIGINT,
  allowed_mime_types TEXT[],
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS storage.objects (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id  TEXT REFERENCES storage.buckets(id),
  name       TEXT,
  owner      UUID,
  metadata   JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION storage.foldername(name TEXT)
RETURNS TEXT[]
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1]
$$;

-- 4. Suivi des migrations appliquées -------------------------------------------
CREATE TABLE IF NOT EXISTS public._migrations (
  name       TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
