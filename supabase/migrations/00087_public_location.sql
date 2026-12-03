-- =============================================================================
-- 00087 — Kaabo Maps : position publique calculée en base (Doc 1 § 10.4)
-- =============================================================================
-- La position exacte d'un logement reste privée. Ce qui est montré au public
-- est une position décalée de 120 à 350 m (sauf accord du propriétaire).
--
-- Deux défauts corrigés ici :
--  1. Les filtres géographiques de la recherche portaient sur la position
--     EXACTE : en déplaçant la carte, on pouvait encadrer la vraie position.
--  2. Le décalage était dérivé de l'identifiant de l'annonce (sha256 sans
--     secret, code public) : n'importe qui pouvait l'inverser.
--
-- Désormais le décalage est TIRÉ AU HASARD une fois par annonce et stocké
-- (public_offset_bearing, public_offset_m). Ces deux colonnes ne sont jamais
-- renvoyées par l'application. La position publique est une colonne générée,
-- indexée ; l'application la lit telle quelle et ne la recalcule plus.
-- Le décalage reste stable d'un affichage à l'autre : faire la moyenne de
-- plusieurs chargements ne rapproche pas de la vraie position.
--
-- ATTENTION : modifier kaabo_public_point ne recalcule pas les valeurs
-- stockées ; il faut ensuite lancer UPDATE properties SET location = location.
-- =============================================================================

-- Repart d'un état propre si une version de travail de cette migration
-- (décalage dérivé de l'identifiant) a été appliquée sur une base.
DROP INDEX IF EXISTS public.properties_public_location_gix;
ALTER TABLE public.properties DROP COLUMN IF EXISTS public_location;
DROP FUNCTION IF EXISTS public.kaabo_public_point(uuid, geography, boolean, text);

ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS public_offset_bearing float8 NOT NULL DEFAULT (random() * 2 * pi()),
  ADD COLUMN IF NOT EXISTS public_offset_m float8 NOT NULL DEFAULT (120 + random() * 230);

COMMENT ON COLUMN public.properties.public_offset_bearing IS
  'PRIVÉ — direction du décalage de la position publique (radians). Ne jamais renvoyer au client.';
COMMENT ON COLUMN public.properties.public_offset_m IS
  'PRIVÉ — distance du décalage de la position publique (mètres). Ne jamais renvoyer au client.';

CREATE OR REPLACE FUNCTION public.kaabo_public_point(
  p_loc geography,
  p_exact boolean,
  p_accuracy text,
  p_bearing float8,
  p_dist float8
) RETURNS geometry
LANGUAGE sql IMMUTABLE PARALLEL SAFE
-- search_path figé : la colonne générée doit se recalculer pareil sous
-- pg_restore (search_path vide) ou dans toute session restreinte.
SET search_path = public, pg_catalog
AS $$
  SELECT CASE
    -- Une position « ville » n'est pas une position de logement.
    WHEN p_loc IS NULL OR p_accuracy IS NOT DISTINCT FROM 'CITY' THEN NULL
    -- Position exacte autorisée : arrondie à 5 décimales (~1 m).
    WHEN coalesce(p_exact, false) THEN
      ST_SetSRID(ST_MakePoint(floor(ST_X(p_loc::geometry) * 100000 + 0.5) / 100000,
                              floor(ST_Y(p_loc::geometry) * 100000 + 0.5) / 100000), 4326)
    -- Sinon : décalée, arrondie à 4 décimales (~11 m).
    ELSE (
      SELECT ST_SetSRID(ST_MakePoint(
               floor((lng + p_dist * sin(p_bearing) / (111320 * cos(radians(lat)))) * 10000 + 0.5) / 10000,
               floor((lat + p_dist * cos(p_bearing) / 111320) * 10000 + 0.5) / 10000), 4326)
        FROM (SELECT ST_Y(p_loc::geometry) AS lat, ST_X(p_loc::geometry) AS lng) v
    )
  END
$$;

COMMENT ON FUNCTION public.kaabo_public_point(geography, boolean, text, float8, float8) IS
  'Position publique d''une annonce : exacte si autorisée, sinon décalée par le décalage aléatoire stocké.';

ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS public_location geometry
  GENERATED ALWAYS AS (public.kaabo_public_point(
    location, exact_location_public, location_accuracy, public_offset_bearing, public_offset_m)) STORED;

CREATE INDEX IF NOT EXISTS properties_public_location_gix ON public.properties USING gist (public_location);

COMMENT ON COLUMN public.properties.public_location IS
  'Position publique (approximative sauf accord du propriétaire). Seule position utilisable par les filtres et l''affichage publics.';

-- Les lieux proches étaient relevés autour de l'ancienne position publique :
-- on les fait relever à nouveau (la liste actuelle reste affichée d'ici là).
ALTER TABLE public.property_nearby DROP CONSTRAINT IF EXISTS property_nearby_status_check;
ALTER TABLE public.property_nearby
  ADD CONSTRAINT property_nearby_status_check CHECK (status IN ('DONE', 'ERROR', 'STALE'));
-- On vide aussi la liste : ses distances, relevées autour de l'ancienne
-- position publique, permettraient de retrouver celle-ci par trilatération.
UPDATE public.property_nearby SET status = 'STALE', pois = '[]'::jsonb WHERE status IN ('DONE', 'ERROR');
