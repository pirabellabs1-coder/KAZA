-- =============================================================================
-- 00083 — Lot 2, C3 : historique de la disponibilité des annonces
-- =============================================================================
-- Journal en ajout seul (append-only) des événements de fraîcheur :
--   CONFIRMED          le propriétaire confirme que le bien est disponible
--   REACTIVATED        le propriétaire remet l'annonce en ligne (vaut confirmation)
--   RESET_ON_APPROVAL  validation ou réaffichage par la modération
--   REMINDED           rappel envoyé (14 jours sans confirmation)
--   EXPIRED            retrait de la recherche (30 jours sans confirmation)
-- L'état « à confirmer » n'est PAS stocké : il est dérivé de
-- `properties.availability_confirmed_at` (src/lib/listings/freshness.ts).
-- Écriture uniquement par le serveur ; aucune modification ni suppression
-- possible pour les utilisateurs. Lecture : propriétaire de l'annonce et admin.
-- Aucune donnée existante n'est modifiée.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.listing_availability_events (
  id           BIGSERIAL PRIMARY KEY,
  property_id  UUID NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  actor_id     UUID REFERENCES public.users(id) ON DELETE SET NULL,
  event        TEXT NOT NULL CHECK (event IN ('CONFIRMED', 'REACTIVATED', 'RESET_ON_APPROVAL', 'REMINDED', 'EXPIRED')),
  occurred_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  source       TEXT NOT NULL DEFAULT 'app',
  -- Date de confirmation avant / après l'événement (traçabilité).
  confirmed_before TIMESTAMPTZ,
  confirmed_after  TIMESTAMPTZ
);

COMMENT ON TABLE public.listing_availability_events IS
  'Historique append-only de la fraîcheur des annonces (Lot 2, C3).';

CREATE INDEX IF NOT EXISTS listing_availability_events_property_idx
  ON public.listing_availability_events (property_id, occurred_at DESC);

ALTER TABLE public.listing_availability_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS listing_availability_events_select ON public.listing_availability_events;
CREATE POLICY listing_availability_events_select
  ON public.listing_availability_events FOR SELECT
  USING (
    EXISTS (SELECT 1 FROM public.properties p WHERE p.id = property_id AND p.owner_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.role = 'ADMIN')
  );

-- Append-only : aucun droit d'écriture pour les rôles applicatifs utilisateurs.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.listing_availability_events FROM authenticated, anon;
GRANT SELECT ON public.listing_availability_events TO authenticated;
