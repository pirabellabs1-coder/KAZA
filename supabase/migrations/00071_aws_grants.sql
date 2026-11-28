-- =============================================================================
-- 00071 — Droits du rôle applicatif `authenticated` (AWS RDS)
-- =============================================================================
-- Sous Supabase, les rôles anon/authenticated recevaient automatiquement les
-- droits sur le schéma public ; la sécurité réelle est faite par les policies
-- RLS. On reproduit ce comportement sur RDS : droits larges + RLS.
-- Les tables SANS RLS activé restent donc accessibles au rôle authenticated,
-- exactement comme avant (le client admin, lui, contourne le RLS en tant que
-- propriétaire des tables).
-- =============================================================================

GRANT USAGE ON SCHEMA public TO authenticated, anon;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO authenticated;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO authenticated;

-- wallet_debit reste réservée au client admin (cf. 00047 : REVOKE FROM PUBLIC).
REVOKE EXECUTE ON FUNCTION public.wallet_debit(UUID, NUMERIC, wallet_tx_type, TEXT, UUID, JSONB) FROM authenticated;

-- Table interne de suivi des migrations : jamais exposée.
REVOKE ALL ON public._migrations FROM authenticated, anon;

-- Fonction appelée par src/lib/webhooks/dispatch.ts mais absente des
-- migrations Supabase (l'appel échouait silencieusement).
CREATE OR REPLACE FUNCTION public.bump_webhook_failure(p_id UUID)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.webhook_endpoints
     SET failure_count = failure_count + 1
   WHERE id = p_id
$$;
REVOKE EXECUTE ON FUNCTION public.bump_webhook_failure(UUID) FROM PUBLIC, authenticated;
