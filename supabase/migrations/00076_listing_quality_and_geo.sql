-- =============================================================================
-- 00076 — Qualité des annonces et géographie (Kaabo Maps, socle)
--
--  * Localisation structurée : pays, ville, quartier (au lieu d'une seule
--    adresse texte), niveau de précision de la position et choix du
--    propriétaire d'afficher ou non la position exacte.
--  * Fraîcheur : date de dernière confirmation de disponibilité.
--  * Historique des changements de prix et de statut.
--  * Lieux proches (écoles, santé, commerces…) mis en cache par annonce,
--    avec leur source et leur date.
--
-- Additif uniquement : aucune colonne ni donnée existante n'est modifiée.
-- =============================================================================

ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS country_code CHAR(2),
  ADD COLUMN IF NOT EXISTS city TEXT,
  ADD COLUMN IF NOT EXISTS neighborhood TEXT,
  -- GPS   : position relevée sur place avec le téléphone
  -- PIN   : repère placé à la main sur la carte par le propriétaire
  -- CITY  : aucune position précise, seulement la ville
  -- VERIFIED : position contrôlée par l'équipe Kaabo
  ADD COLUMN IF NOT EXISTS location_accuracy TEXT
    CHECK (location_accuracy IN ('GPS', 'PIN', 'CITY', 'VERIFIED')),
  ADD COLUMN IF NOT EXISTS exact_location_public BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS availability_confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS availability_reminded_at TIMESTAMPTZ;

UPDATE public.properties
   SET availability_confirmed_at = COALESCE(updated_at, created_at)
 WHERE availability_confirmed_at IS NULL;

ALTER TABLE public.properties
  ALTER COLUMN availability_confirmed_at SET DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_properties_location_gist
  ON public.properties USING GIST (location);
CREATE INDEX IF NOT EXISTS idx_properties_status_created
  ON public.properties (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_properties_city
  ON public.properties (lower(city));
CREATE INDEX IF NOT EXISTS idx_properties_status_price
  ON public.properties (status, price);

-- -----------------------------------------------------------------------------
-- Historique des changements (prix, statut) — alimente la confiance et, plus
-- tard, l'analyse des prix. Écrit par un trigger, lu par l'administration.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.property_history (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id UUID NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  field       TEXT NOT NULL CHECK (field IN ('price', 'status')),
  old_value   TEXT,
  new_value   TEXT,
  changed_by  UUID,
  changed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_property_history_property
  ON public.property_history (property_id, changed_at DESC);

ALTER TABLE public.property_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.property_history FROM authenticated, anon;

CREATE OR REPLACE FUNCTION public.log_property_history()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor UUID := NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
BEGIN
  IF NEW.price IS DISTINCT FROM OLD.price THEN
    INSERT INTO public.property_history (property_id, field, old_value, new_value, changed_by)
    VALUES (NEW.id, 'price', OLD.price::text, NEW.price::text, v_actor);
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO public.property_history (property_id, field, old_value, new_value, changed_by)
    VALUES (NEW.id, 'status', OLD.status::text, NEW.status::text, v_actor);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_property_history ON public.properties;
CREATE TRIGGER trg_property_history
  AFTER UPDATE OF price, status ON public.properties
  FOR EACH ROW
  EXECUTE FUNCTION public.log_property_history();

-- -----------------------------------------------------------------------------
-- Lieux proches d'une annonce (cache). Source : OpenStreetMap (licence ODbL),
-- interrogé une fois par annonce puis rafraîchi périodiquement. Les distances
-- sont calculées « à vol d'oiseau » par Kaabo.
--   pois : [{ category, name, lat, lng, distance_m }]
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.property_nearby (
  property_id UUID PRIMARY KEY REFERENCES public.properties(id) ON DELETE CASCADE,
  pois        JSONB NOT NULL DEFAULT '[]'::jsonb,
  radius_m    INTEGER NOT NULL,
  source      TEXT NOT NULL DEFAULT 'OpenStreetMap',
  status      TEXT NOT NULL DEFAULT 'DONE' CHECK (status IN ('DONE', 'ERROR')),
  fetched_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.property_nearby ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.property_nearby FROM authenticated, anon;
