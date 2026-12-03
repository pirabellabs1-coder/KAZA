/**
 * Test de fumée du stockage S3 + CloudFront (ressources AWS réelles).
 *   node --conditions=react-server --import tsx tests/db/storage.smoke.ts
 * Variables : S3_BUCKET, S3_PUBLIC_BASE_URL, AWS_REGION, AWS_PROFILE.
 */
import assert from "node:assert/strict";

import { createStorage } from "../../src/lib/db/storage";

const USER = "11111111-2222-3333-4444-555555555555";
const OTHER = "99999999-8888-7777-6666-555555555555";

async function main() {
  const userStorage = createStorage(async () => USER, false);
  const adminStorage = createStorage(async () => null, true);
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    "base64",
  );

  // 1. Upload public (avatars) par l'utilisateur sur son propre préfixe
  const path = `${USER}/smoke-${Date.now()}.png`;
  const up = await userStorage.from("avatars").upload(path, png, { contentType: "image/png", upsert: true });
  assert.equal(up.error, null, up.error?.message);
  console.log("✔ upload avatars/<user>/…");

  // 2. Pas d'écrasement sans upsert
  const dup = await userStorage.from("avatars").upload(path, png, { contentType: "image/png" });
  assert.equal(dup.error?.statusCode, "409");
  console.log("✔ refus d'écraser sans upsert (409)");

  // 3. Lecture publique via CloudFront
  const { publicUrl } = userStorage.from("avatars").getPublicUrl(path).data;
  let res: Response | null = null;
  for (let i = 0; i < 10; i++) {
    res = await fetch(publicUrl);
    if (res.status === 200) break;
    await new Promise((r) => setTimeout(r, 3000));
  }
  assert.equal(res?.status, 200, `CloudFront ${publicUrl} → ${res?.status}`);
  console.log("✔ lecture publique CloudFront (200)");

  // 4. Un utilisateur ne peut pas écrire chez un autre
  const evil = await userStorage.from("avatars").upload(`${OTHER}/x.png`, png, { upsert: true });
  assert.equal(evil.error?.statusCode, "403");
  console.log("✔ écriture hors de son préfixe refusée (403)");

  // 5. Bucket privé : jamais lisible publiquement, URL signée OK
  const priv = `${USER}/doc-${Date.now()}.png`;
  const up2 = await userStorage.from("identity-documents").upload(priv, png, { contentType: "image/png" });
  assert.equal(up2.error, null, up2.error?.message);
  const direct = await fetch(userStorage.from("identity-documents").getPublicUrl(priv).data.publicUrl);
  assert.equal(direct.status, 403, "un document d'identité ne doit pas être public");
  console.log("✔ document privé non accessible via CloudFront (403)");
  const signed = await userStorage.from("identity-documents").createSignedUrl(priv, 60);
  assert.equal(signed.error, null, signed.error?.message);
  assert.equal((await fetch(signed.data!.signedUrl)).status, 200);
  console.log("✔ URL signée du document privé (200)");
  const otherSigned = await createStorage(async () => OTHER, false).from("identity-documents").createSignedUrl(priv, 60);
  assert.ok(otherSigned.error, "un autre utilisateur ne doit pas obtenir d'URL signée");
  console.log("✔ URL signée refusée à un autre utilisateur");

  // 6. Nettoyage (admin)
  const rm = await adminStorage.from("avatars").remove([path]);
  assert.equal(rm.error, null);
  await adminStorage.from("identity-documents").remove([priv]);
  console.log("✔ suppression");
}

main().catch((err) => {
  console.error("✖", err.message ?? err);
  process.exit(1);
});
