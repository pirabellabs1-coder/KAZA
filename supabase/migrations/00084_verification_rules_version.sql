-- =============================================================================
-- 00084 — Lot 2, C4 : traçabilité des analyses anti-fraude
-- =============================================================================
-- `rules_version` : version des règles qui ont produit le score (affichée en
-- modération et inscrite au journal lors d'une validation « suspecte »).
-- Index trigramme sur la description : détection des descriptions quasi
-- identiques entre comptes (extension pg_trgm déjà installée).
-- Aucune donnée existante n'est modifiée ; la table reste réservée au serveur
-- (RLS sans policy, migration 00075).
-- =============================================================================

ALTER TABLE public.listing_verifications
  ADD COLUMN IF NOT EXISTS rules_version TEXT;

COMMENT ON COLUMN public.listing_verifications.rules_version IS
  'Version des règles anti-fraude (src/lib/verification/signals.ts). NULL = analyse antérieure à C4.';

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS idx_properties_description_trgm
  ON public.properties USING gin (description gin_trgm_ops);
