-- =============================================================================
-- 00079 — Points « annonce publiée » : une seule attribution par annonce
--
-- Index unique partiel : deux validations simultanées ne peuvent pas créditer
-- deux fois les +250 points. Additif ; aucune donnée n'est modifiée. Si des
-- doublons existent déjà, l'index n'est pas créé (avertissement) plutôt que de
-- supprimer des lignes.
-- =============================================================================

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM public.kaza_points_transactions
     WHERE type = 'PROPERTY_LISTED' AND metadata ? 'property_id'
     GROUP BY metadata->>'property_id'
    HAVING count(*) > 1
  ) THEN
    RAISE WARNING '00079 : doublons PROPERTY_LISTED existants, index unique non créé';
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS kaza_points_listing_once
      ON public.kaza_points_transactions ((metadata->>'property_id'))
      WHERE type = 'PROPERTY_LISTED';
  END IF;
END $$;
