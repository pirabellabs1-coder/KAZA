-- Tests du garde-fou de modération (migration 00078), base locale :
--   docker exec -i kaza-pg psql -U postgres -d kaza -q < tests/db/moderation-guard.sql
-- Résultat attendu : 1 et 2 restent validés ; 3, 4, 6, 7, 8 passent en PENDING_REVIEW non validés ; 5 validé.
\set ON_ERROR_STOP 1
-- Annonce validée appartenant à un propriétaire, créée il y a 2 jours.
SELECT id AS owner FROM users ORDER BY created_at LIMIT 1 \gset
INSERT INTO properties (owner_id, title, price, property_type, status, approved_at, created_at)
VALUES (:'owner', 'TEST-GUARD validée', 100000, 'APARTMENT', 'AVAILABLE', now(), now() - interval '2 days') RETURNING id AS p1 \gset
CREATE TEMP TABLE r(cas text, statut text, valide boolean);

-- 1) Changement de statut « hors marché » par le propriétaire : reste validée.
BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', :'owner', true);
UPDATE properties SET status = 'UNAVAILABLE' WHERE id = :'p1'; RESET ROLE;
INSERT INTO r SELECT '1 hors marché', status, approved_at IS NOT NULL FROM properties WHERE id = :'p1'; COMMIT;
-- 2) Remise en ligne : redevient disponible sans modération (déjà validée).
BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', :'owner', true);
UPDATE properties SET status = 'AVAILABLE' WHERE id = :'p1'; RESET ROLE;
INSERT INTO r SELECT '2 remise en ligne', status, approved_at IS NOT NULL FROM properties WHERE id = :'p1'; COMMIT;
-- 3) Changement du prix : repart en modération.
BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', :'owner', true);
UPDATE properties SET price = 50000 WHERE id = :'p1'; RESET ROLE;
INSERT INTO r SELECT '3 prix modifié', status, approved_at IS NOT NULL FROM properties WHERE id = :'p1'; COMMIT;
-- 4) Tentative de se remettre en ligne et de se valider soi-même.
BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', :'owner', true);
UPDATE properties SET status = 'AVAILABLE', approved_at = now() WHERE id = :'p1'; RESET ROLE;
INSERT INTO r SELECT '4 auto-validation', status, approved_at IS NOT NULL FROM properties WHERE id = :'p1'; COMMIT;
-- 5) Validation par la modération (rôle propriétaire de la base).
UPDATE properties SET status = 'AVAILABLE', approved_at = now() WHERE id = :'p1';
INSERT INTO r SELECT '5 validée par admin', status, approved_at IS NOT NULL FROM properties WHERE id = :'p1';
-- 6) Ajout d'une photo par le propriétaire : repart en modération.
BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', :'owner', true);
INSERT INTO property_photos (property_id, photo_url) VALUES (:'p1', 'https://exemple.invalide/x.jpg'); RESET ROLE;
INSERT INTO r SELECT '6 photo ajoutée', status, approved_at IS NOT NULL FROM properties WHERE id = :'p1'; COMMIT;
-- 7) Titre modifié après revalidation.
UPDATE properties SET status = 'AVAILABLE', approved_at = now() WHERE id = :'p1';
BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', :'owner', true);
UPDATE properties SET title = 'TEST-GUARD titre changé' WHERE id = :'p1'; RESET ROLE;
INSERT INTO r SELECT '7 titre modifié', status, approved_at IS NOT NULL FROM properties WHERE id = :'p1'; COMMIT;
-- 8) Création directe « en ligne » par un utilisateur (auto-approbation désactivée).
BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', :'owner', true);
INSERT INTO properties (owner_id, title, price, property_type, status) VALUES (:'owner', 'TEST-GUARD création', 1, 'STUDIO', 'AVAILABLE'); RESET ROLE;
INSERT INTO r SELECT '8 création en ligne', status, approved_at IS NOT NULL FROM properties WHERE title = 'TEST-GUARD création'; COMMIT;

-- 9) Masquée par la modération (validation retirée), puis remise en ligne par
--    le propriétaire : l'annonce doit rester hors ligne (PENDING_REVIEW).
UPDATE properties SET status = 'UNAVAILABLE', approved_at = NULL WHERE id = :'p1';
BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', :'owner', true);
UPDATE properties SET status = 'AVAILABLE' WHERE id = :'p1'; RESET ROLE;
INSERT INTO r SELECT '9 masquée puis republiée', status, approved_at IS NOT NULL FROM properties WHERE id = :'p1'; COMMIT;

SELECT * FROM r ORDER BY cas;
DELETE FROM properties WHERE title LIKE 'TEST-GUARD%';
