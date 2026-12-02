-- =============================================================================
-- 00082 — Lot 2, C2 : recherches enregistrées et alertes quotidiennes
-- =============================================================================
-- 1. `saved_searches.criteria_hash` : empreinte (sha256) des critères canoniques
--    (src/lib/search/criteria.ts). Index unique (user_id, criteria_hash) : une
--    même recherche n'est enregistrée qu'une fois par utilisateur, y compris en
--    cas de double clic. Les anciennes lignes gardent une empreinte NULL.
-- 2. `saved_search_matches` : annonces trouvées pour une alerte, en attente du
--    récapitulatif quotidien. Écrite uniquement par la tâche planifiée (client
--    serveur) ; l'utilisateur ne peut que lire les correspondances de SES alertes.
-- Aucune donnée existante n'est modifiée.
-- =============================================================================

ALTER TABLE public.saved_searches
  ADD COLUMN IF NOT EXISTS criteria_hash TEXT;

COMMENT ON COLUMN public.saved_searches.criteria_hash IS
  'sha256 des critères canoniques (Lot 2, C2). NULL pour les recherches enregistrées avant C2.';

CREATE UNIQUE INDEX IF NOT EXISTS saved_searches_user_criteria_uidx
  ON public.saved_searches (user_id, criteria_hash)
  WHERE criteria_hash IS NOT NULL;

COMMENT ON COLUMN public.saved_searches.last_notified_at IS
  'Fin de la dernière fenêtre traitée par la tâche d''alertes : seules les annonces validées après cette date sont recherchées.';

CREATE TABLE IF NOT EXISTS public.saved_search_matches (
  saved_search_id UUID NOT NULL REFERENCES public.saved_searches(id) ON DELETE CASCADE,
  property_id     UUID NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  matched_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  digest_sent_at  TIMESTAMPTZ,
  attempts        INTEGER NOT NULL DEFAULT 0,
  last_error      TEXT,
  PRIMARY KEY (saved_search_id, property_id)
);

COMMENT ON TABLE public.saved_search_matches IS
  'Annonces correspondant à une alerte, en attente du récapitulatif quotidien (Lot 2, C2).';

CREATE INDEX IF NOT EXISTS saved_search_matches_pending_idx
  ON public.saved_search_matches (saved_search_id)
  WHERE digest_sent_at IS NULL;

ALTER TABLE public.saved_search_matches ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS saved_search_matches_select_own ON public.saved_search_matches;
CREATE POLICY saved_search_matches_select_own
  ON public.saved_search_matches FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.saved_searches s
       WHERE s.id = saved_search_id AND s.user_id = auth.uid()
    )
  );

GRANT SELECT ON public.saved_search_matches TO authenticated;
