/**
 * Test de fumée de la vérification anti-fraude (Postgres local + médias réels).
 *   DATABASE_URL=... node --conditions=react-server --import tsx tests/db/verification.smoke.ts
 * Crée deux annonces de test (la 2e réutilise une photo de la 1re), lance
 * l'analyse et vérifie les constats, puis supprime les données de test.
 */
import assert from "node:assert/strict";

import { getPool } from "../../src/lib/db/pool";
import { runListingVerification } from "../../src/lib/verification/run";

const OWNER = "b2c3d4e5-f6a7-8901-bcde-f12345678901";
const PHOTOS = [
  "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?w=800&q=70",
  "https://images.unsplash.com/photo-1484154218962-a197022b5858?w=800&q=70",
  "https://images.unsplash.com/photo-1502672260266-1c1ef2d93688?w=800&q=70",
];
const VIDEO = "https://do9xhe0268t59.cloudfront.net/property-videos/test/verif-test.mp4";

async function createProperty(title: string, lat: number, lng: number): Promise<string> {
  const r = await getPool().query<{ id: string }>(
    `INSERT INTO properties (owner_id, title, description, price, bedrooms, bathrooms, property_type, address, location, status)
     VALUES ($1, $2, 'Appartement de test', 100000, 2, 1, 'APARTMENT', 'Cotonou',
             ST_SetSRID(ST_MakePoint($4, $3), 4326)::geography, 'PENDING_REVIEW') RETURNING id`,
    [OWNER, title, lat, lng],
  );
  return r.rows[0].id;
}

async function main() {
  const pool = getPool();
  const a = await createProperty("Test vérif A", 6.365, 2.41); // vidéo géolocalisée ici
  const b = await createProperty("Test vérif B", 9.3, 2.6); // ~330 km plus loin
  try {
    for (const [i, url] of PHOTOS.entries()) {
      await pool.query(`INSERT INTO property_photos (property_id, photo_url, display_order) VALUES ($1,$2,$3)`, [a, url, i]);
    }
    await pool.query(
      `INSERT INTO property_videos (property_id, video_url, storage_path, mime_type, size_bytes) VALUES ($1,$2,'test/verif-test.mp4','video/mp4',78320)`,
      [a, VIDEO],
    );
    // Annonce B : réutilise la 1re photo de A + vidéo de A (prise à Cotonou)
    await pool.query(`INSERT INTO property_photos (property_id, photo_url, display_order) VALUES ($1,$2,0)`, [b, PHOTOS[0]]);
    await pool.query(
      `INSERT INTO property_videos (property_id, video_url, storage_path, mime_type, size_bytes) VALUES ($1,$2,'test/verif-test.mp4','video/mp4',78320)`,
      [b, VIDEO],
    );

    const idA = await runListingVerification(a, null);
    const ra = (await pool.query(`SELECT * FROM listing_verifications WHERE id=$1`, [idA])).rows[0];
    console.log("A :", ra.status, ra.verdict, ra.risk_score, ra.ai_status, ra.findings.map((f: { code: string }) => f.code));
    assert.equal(ra.status, "DONE", ra.error);
    assert.ok(ra.findings.some((f: { code: string }) => f.code === "gps_ok"), "vidéo géolocalisée près de l'adresse");
    assert.equal(ra.media_counts.videoFrames, 4, "4 images extraites de la vidéo");

    const idB = await runListingVerification(b, null);
    const rb = (await pool.query(`SELECT * FROM listing_verifications WHERE id=$1`, [idB])).rows[0];
    console.log("B :", rb.status, rb.verdict, rb.risk_score, rb.findings.map((f: { code: string }) => f.code));
    assert.equal(rb.status, "DONE", rb.error);
    const codes = rb.findings.map((f: { code: string }) => f.code);
    assert.ok(codes.includes("reused_media"), "photo réutilisée détectée");
    assert.ok(codes.includes("gps_far"), "vidéo prise loin de l'adresse détectée");
    assert.equal(rb.verdict, "SUSPECT");
    console.log("✔ vérification anti-fraude : contrôles automatiques OK");
  } finally {
    await pool.query(`DELETE FROM properties WHERE id = ANY($1)`, [[a, b]]);
    await pool.end();
  }
}

main().catch((e) => {
  console.error("✖", e.message ?? e);
  process.exit(1);
});
