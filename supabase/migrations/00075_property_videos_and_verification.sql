-- =============================================================================
-- 00075 — Vidéos d'annonce + vérification anti-fraude des médias
-- =============================================================================
-- 1. property_videos : vidéo(s) filmée(s) du logement, stockée(s) dans S3
--    (préfixe property-videos/). Mêmes règles d'accès que property_photos.
-- 2. listing_verifications : rapports d'analyse automatique des médias
--    (contrôles déterministes + analyse IA) consultés par les administrateurs.
--    RLS activé SANS policy : seul le client admin (serveur) y accède.
-- 3. listing_media_hashes : empreintes des photos/images de vidéo, pour
--    détecter les médias réutilisés d'une annonce à l'autre.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.property_videos (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id   UUID NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  video_url     TEXT NOT NULL,
  storage_path  TEXT NOT NULL,
  mime_type     TEXT NOT NULL,
  size_bytes    BIGINT NOT NULL CHECK (size_bytes > 0),
  duration_s    NUMERIC(8,2),
  width         INTEGER,
  height        INTEGER,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_property_videos_property ON public.property_videos(property_id);

ALTER TABLE public.property_videos ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS property_videos_select_all ON public.property_videos;
CREATE POLICY property_videos_select_all
  ON public.property_videos FOR SELECT
  USING (true);

DROP POLICY IF EXISTS property_videos_insert_owner ON public.property_videos;
CREATE POLICY property_videos_insert_owner
  ON public.property_videos FOR INSERT
  WITH CHECK (EXISTS (
    SELECT 1 FROM public.properties p WHERE p.id = property_id AND p.owner_id = auth.uid()
  ));

DROP POLICY IF EXISTS property_videos_delete_owner ON public.property_videos;
CREATE POLICY property_videos_delete_owner
  ON public.property_videos FOR DELETE
  USING (EXISTS (
    SELECT 1 FROM public.properties p WHERE p.id = property_id AND p.owner_id = auth.uid()
  ));

-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.listing_verifications (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id   UUID NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  status        TEXT NOT NULL DEFAULT 'PENDING'
                CHECK (status IN ('PENDING','RUNNING','DONE','ERROR')),
  -- 0 = aucun signal, 100 = fraude très probable
  risk_score    INTEGER CHECK (risk_score BETWEEN 0 AND 100),
  verdict       TEXT CHECK (verdict IN ('OK','A_VERIFIER','SUSPECT')),
  -- Liste de constats : [{ code, level: info|warning|danger, title, detail, source: auto|ia }]
  findings      JSONB NOT NULL DEFAULT '[]'::jsonb,
  ai_summary    TEXT,
  ai_model      TEXT,
  ai_status     TEXT CHECK (ai_status IN ('DONE','DISABLED','ERROR','REFUSED')),
  media_counts  JSONB NOT NULL DEFAULT '{}'::jsonb,
  error         TEXT,
  requested_by  UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at  TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_listing_verifications_property
  ON public.listing_verifications(property_id, created_at DESC);

ALTER TABLE public.listing_verifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.listing_verifications FROM authenticated, anon;

-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.listing_media_hashes (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id   UUID NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  media_url     TEXT NOT NULL,
  media_kind    TEXT NOT NULL CHECK (media_kind IN ('photo','video_frame')),
  sha256        TEXT NOT NULL,
  dhash         TEXT NOT NULL,          -- empreinte perceptuelle 64 bits (hex)
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (property_id, media_url)
);

CREATE INDEX IF NOT EXISTS idx_listing_media_hashes_sha ON public.listing_media_hashes(sha256);

ALTER TABLE public.listing_media_hashes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.listing_media_hashes FROM authenticated, anon;
