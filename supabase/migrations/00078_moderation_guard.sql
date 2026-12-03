-- =============================================================================
-- 00078 — Garde-fou de modération dans la base
--
-- Règle : une annonce ne peut être en ligne (AVAILABLE) que si elle a été
-- validée (approved_at), et toute modification sensible d'une annonce validée
-- la renvoie en modération. Appliqué dans la base, pour qu'aucune action
-- serveur — existante ou future — ne puisse le contourner.
--
-- Portée : uniquement les écritures faites pour le compte d'un utilisateur
-- (rôle « authenticated »). Les opérations de l'administration, de la
-- modération et des tâches planifiées passent par le rôle propriétaire des
-- tables et ne sont pas concernées.
--
-- Additif et réversible (voir docs/EXPLOITATION.md).
-- =============================================================================

CREATE OR REPLACE FUNCTION public.properties_moderation_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_auto_approve BOOLEAN := false;
  v_verified BOOLEAN := false;
BEGIN
  -- Rôle de la requête (SET LOCAL ROLE authenticated côté application) ; la
  -- fonction s'exécute avec les droits du propriétaire pour lire les réglages.
  IF current_setting('role', true) IS DISTINCT FROM 'authenticated' THEN
    RETURN NEW;
  END IF;
  -- Mise à jour faite par un autre déclencheur de modération (photos,
  -- vidéos) : déjà décidée côté base, on ne la contredit pas.
  IF pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- Publication directe seulement si l'auto-approbation est active ET le
    -- propriétaire vérifié ; sinon l'annonce part en modération.
    IF NEW.status = 'AVAILABLE' THEN
      SELECT COALESCE((value->>'autoApprove')::boolean, false) INTO v_auto_approve
        FROM public.platform_settings WHERE key = 'moderation';
      SELECT COALESCE(is_verified, false) INTO v_verified
        FROM public.users WHERE id = NEW.owner_id;
      IF COALESCE(v_auto_approve, false) AND COALESCE(v_verified, false) THEN
        NEW.approved_at := NOW();
      ELSE
        NEW.status := 'PENDING_REVIEW';
        NEW.approved_at := NULL;
      END IF;
    ELSE
      NEW.approved_at := NULL;
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE : un utilisateur ne se valide jamais lui-même.
  NEW.approved_at := OLD.approved_at;

  IF OLD.approved_at IS NOT NULL AND (
       NEW.title IS DISTINCT FROM OLD.title
    OR NEW.description IS DISTINCT FROM OLD.description
    OR NEW.price IS DISTINCT FROM OLD.price
    OR NEW.address IS DISTINCT FROM OLD.address
    OR NEW.location IS DISTINCT FROM OLD.location
    OR NEW.city IS DISTINCT FROM OLD.city
    OR NEW.neighborhood IS DISTINCT FROM OLD.neighborhood
    OR NEW.country_code IS DISTINCT FROM OLD.country_code
    OR NEW.bedrooms IS DISTINCT FROM OLD.bedrooms
    OR NEW.bathrooms IS DISTINCT FROM OLD.bathrooms
    OR NEW.square_meters IS DISTINCT FROM OLD.square_meters
    OR NEW.property_type IS DISTINCT FROM OLD.property_type
    OR NEW.listing_type IS DISTINCT FROM OLD.listing_type
    OR NEW.panorama_url IS DISTINCT FROM OLD.panorama_url
    OR NEW.panorama_scenes IS DISTINCT FROM OLD.panorama_scenes
  ) THEN
    NEW.approved_at := NULL;
  END IF;

  IF NEW.status = 'AVAILABLE' AND NEW.approved_at IS NULL THEN
    NEW.status := 'PENDING_REVIEW';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_properties_moderation_guard ON public.properties;
CREATE TRIGGER trg_properties_moderation_guard
  BEFORE INSERT OR UPDATE ON public.properties
  FOR EACH ROW
  EXECUTE FUNCTION public.properties_moderation_guard();

-- -----------------------------------------------------------------------------
-- Photos et vidéos : en ajouter ou en retirer sur une annonce validée la
-- renvoie en modération. Exception : la première heure après la création
-- (envoi des photos par l'assistant de publication).
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.property_media_moderation_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_property UUID := COALESCE(NEW.property_id, OLD.property_id);
BEGIN
  -- `session_user` reste celui de la connexion ; le rôle courant de la
  -- requête (avant SECURITY DEFINER) est lu via le paramètre `role`.
  IF current_setting('role', true) IS DISTINCT FROM 'authenticated' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  UPDATE public.properties
     SET approved_at = NULL,
         status = CASE WHEN status = 'AVAILABLE' THEN 'PENDING_REVIEW'::property_status ELSE status END
   WHERE id = v_property
     AND approved_at IS NOT NULL
     AND created_at < NOW() - INTERVAL '1 hour';
  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_property_photos_moderation ON public.property_photos;
CREATE TRIGGER trg_property_photos_moderation
  AFTER INSERT OR DELETE ON public.property_photos
  FOR EACH ROW
  EXECUTE FUNCTION public.property_media_moderation_guard();

DROP TRIGGER IF EXISTS trg_property_videos_moderation ON public.property_videos;
CREATE TRIGGER trg_property_videos_moderation
  AFTER INSERT OR DELETE ON public.property_videos
  FOR EACH ROW
  EXECUTE FUNCTION public.property_media_moderation_guard();
