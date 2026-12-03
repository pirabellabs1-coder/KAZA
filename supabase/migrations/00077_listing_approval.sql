-- =============================================================================
-- 00077 — Trace de l'approbation d'une annonce
--
-- `approved_at` : date à laquelle l'annonce a été validée (par la modération,
-- ou automatiquement pour un propriétaire vérifié quand l'auto-approbation est
-- active). Un propriétaire ne peut (re)mettre en ligne lui-même qu'une annonce
-- déjà validée ; sinon elle repart en modération. Additif.
-- =============================================================================

ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;

-- Les annonces déjà en ligne (ou louées, réservées, vendues) ont été validées.
UPDATE public.properties
   SET approved_at = COALESCE(updated_at, created_at)
 WHERE approved_at IS NULL
   AND status::text IN ('AVAILABLE', 'RENTED', 'RESERVED', 'SOLD');
