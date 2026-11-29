-- =============================================================================
-- 00080 — Garde-fou de visibilité publique (Lot 2, C0)
--
-- Règle : une annonce ne peut être « disponible » (donc publique) que si elle
-- a été validée par la modération (approved_at renseigné). Complète 00078, qui
-- ne vise que les écritures faites pour le compte d'un utilisateur : celle-ci
-- s'applique à TOUS les rôles (administration, tâches planifiées, fin de bail,
-- annulation de réservation…). Une écriture qui mettrait « disponible » une
-- annonce jamais validée la renvoie en modération au lieu de la publier.
--
-- Les validations (approveProperty, réaffichage admin, auto-approbation)
-- écrivent statut et approved_at ensemble : elles ne sont pas concernées.
-- Le déclencheur s'exécute après trg_properties_moderation_guard (ordre
-- alphabétique des noms), donc sur la décision déjà prise par 00078.
--
-- Additif : aucune donnée existante n'est modifiée. Retour arrière :
--   DROP TRIGGER IF EXISTS trg_properties_public_visibility ON public.properties;
--   DROP FUNCTION IF EXISTS public.properties_public_visibility_guard();
-- =============================================================================

DO $$
DECLARE
  v_count INTEGER;
BEGIN
  SELECT count(*) INTO v_count
    FROM public.properties
   WHERE status = 'AVAILABLE' AND approved_at IS NULL;
  IF v_count > 0 THEN
    -- Information seulement : ces annonces ne sont plus affichées au public
    -- (filtre applicatif) ; la base ne les modifie pas.
    RAISE NOTICE '00080 : % annonce(s) disponible(s) sans validation', v_count;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.properties_public_visibility_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status = 'AVAILABLE' AND NEW.approved_at IS NULL THEN
    NEW.status := 'PENDING_REVIEW';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_properties_public_visibility ON public.properties;
CREATE TRIGGER trg_properties_public_visibility
  BEFORE INSERT OR UPDATE ON public.properties
  FOR EACH ROW
  EXECUTE FUNCTION public.properties_public_visibility_guard();
