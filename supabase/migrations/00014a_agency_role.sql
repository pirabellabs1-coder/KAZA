-- =============================================================================
-- 00014a — Rôle AGENCY dans l'enum user_role
-- =============================================================================
-- Le rôle AGENCY est utilisé par le code (espace /agency, middleware RBAC) et
-- par les migrations 00015+ (policies), mais n'avait jamais été ajouté à
-- l'enum par une migration : il avait été créé à la main sur l'ancien projet
-- Supabase. Sur une base neuve (AWS RDS), on l'ajoute explicitement.
-- =============================================================================

ALTER TYPE public.user_role ADD VALUE IF NOT EXISTS 'AGENCY';
