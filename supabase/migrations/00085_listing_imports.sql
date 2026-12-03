-- =============================================================================
-- 00085 — Lot 2, C5 : import CSV d'annonces (propriétaires et agences)
-- =============================================================================
-- 1. `properties.import_ref` : référence externe de l'annonce chez le
--    propriétaire (colonne `reference_externe` du CSV). Index unique
--    (owner_id, import_ref) : réimporter le même fichier ne recrée rien.
-- 2. `listing_imports` : trace de chaque import (fichier, empreinte, état,
--    compteurs, erreurs par ligne). Écrite par le serveur uniquement ;
--    l'utilisateur lit ses propres imports. Un seul import « RUNNING » par
--    compte à la fois (index unique partiel).
-- Aucune donnée existante n'est modifiée.
-- =============================================================================

ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS import_ref TEXT;

COMMENT ON COLUMN public.properties.import_ref IS
  'Référence externe fournie à l''import CSV (Lot 2, C5). NULL pour les annonces saisies dans le formulaire.';

CREATE UNIQUE INDEX IF NOT EXISTS properties_owner_import_ref_uidx
  ON public.properties (owner_id, import_ref)
  WHERE import_ref IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.listing_imports (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  file_name     TEXT NOT NULL,
  file_sha256   TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('PREVIEWED', 'RUNNING', 'COMPLETED', 'FAILED')),
  total_rows    INTEGER NOT NULL DEFAULT 0,
  valid_rows    INTEGER NOT NULL DEFAULT 0,
  invalid_rows  INTEGER NOT NULL DEFAULT 0,
  duplicate_rows INTEGER NOT NULL DEFAULT 0,
  created_rows  INTEGER NOT NULL DEFAULT 0,
  -- [{ line, ref, errors: [..] }] — jamais de données personnelles en plus.
  errors        JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at  TIMESTAMPTZ
);

COMMENT ON TABLE public.listing_imports IS 'Historique des imports CSV d''annonces (Lot 2, C5).';

CREATE INDEX IF NOT EXISTS listing_imports_user_idx ON public.listing_imports (user_id, created_at DESC);

-- Un seul import en cours par compte : la ligne RUNNING est réservée AVANT
-- toute création. Deux confirmations simultanées ne peuvent donc pas passer
-- ensemble la limite horaire ni le quota d'annonces.
CREATE UNIQUE INDEX IF NOT EXISTS listing_imports_one_running_uidx
  ON public.listing_imports (user_id)
  WHERE status = 'RUNNING';

ALTER TABLE public.listing_imports ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS listing_imports_select_own ON public.listing_imports;
CREATE POLICY listing_imports_select_own
  ON public.listing_imports FOR SELECT
  USING (auth.uid() = user_id);

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.listing_imports FROM authenticated, anon;
GRANT SELECT ON public.listing_imports TO authenticated;
