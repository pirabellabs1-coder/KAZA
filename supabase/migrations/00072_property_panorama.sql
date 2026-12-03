-- =============================================================================
-- 00072 — Visite virtuelle 360° des annonces
-- =============================================================================
-- Colonnes lues et écrites par l'application (actions/properties.ts,
-- lib/queries/properties.ts) mais jamais créées par une migration : elles
-- avaient été ajoutées à la main sur l'ancien projet Supabase. Sur la base
-- neuve AWS RDS, on les crée explicitement.
--   panorama_url    : URL de la scène 360° principale (compatibilité)
--   panorama_scenes : liste des scènes [{ url, title?, ... }]
-- =============================================================================

ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS panorama_url TEXT,
  ADD COLUMN IF NOT EXISTS panorama_scenes JSONB NOT NULL DEFAULT '[]'::jsonb;
