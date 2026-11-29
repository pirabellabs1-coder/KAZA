/**
 * Signature des webhooks FeexPay, vérifiée avec l'exemple publié dans la
 * documentation officielle (docs.feexpay.me, « Signature des webhooks »).
 *   npx tsx --conditions=react-server --test tests/payments/feexpay-signature.test.ts
 */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { feexpayClient } from "../../src/lib/payments/feexpay";

// Valeurs d'exemple publiques de la documentation (secret de démonstration).
const DOC = {
  secret: "fxp_whsec_test_9vQ2kXr7LmN4pT8wZ1yB6cD3fH5jK0sA",
  timestamp: "1762790400",
  deliveryId: "9b2f6c1e-4d7a-4b8e-a1c3-5e6f7a8b9c0d",
  body: '{"reference":"1e636dff-6b81-499e-bf8b-64b4a07a02a8","status":"SUCCESSFUL","amount":250}',
  signature: "eea4da5dab69a92b2daf07af713c0a474b7bcc1fdaf5b4bea38ff22b63300664",
};
const NOW = Number(DOC.timestamp) * 1000 + 60_000;
const verify = (body: string, h: { signature?: string; timestamp?: string; deliveryId?: string }, now = NOW) =>
  feexpayClient.verifyWebhookSignature(body, h, now);
const good = { signature: `v1=${DOC.signature}`, timestamp: DOC.timestamp, deliveryId: DOC.deliveryId };

describe("signature des webhooks FeexPay", () => {
  before(() => {
    process.env.FEEXPAY_WEBHOOK_SECRET = DOC.secret;
  });

  it("accepte l'exemple officiel", () => {
    assert.equal(verify(DOC.body, good), true);
  });

  it("accepte plusieurs signatures (rotation de secret)", () => {
    assert.equal(verify(DOC.body, { ...good, signature: `v1=${"0".repeat(64)}, v1=${DOC.signature}` }), true);
  });

  it("refuse un corps modifié (montant falsifié)", () => {
    assert.equal(verify(DOC.body.replace("250", "1"), good), false);
  });

  it("refuse une signature fausse, absente ou sans préfixe v1", () => {
    assert.equal(verify(DOC.body, { ...good, signature: `v1=${"a".repeat(64)}` }), false);
    assert.equal(verify(DOC.body, { ...good, signature: DOC.signature }), false);
    assert.equal(verify(DOC.body, { ...good, signature: undefined }), false);
  });

  it("refuse un autre identifiant d'envoi ou un en-tête manquant", () => {
    assert.equal(verify(DOC.body, { ...good, deliveryId: "autre" }), false);
    assert.equal(verify(DOC.body, { ...good, timestamp: undefined }), false);
  });

  it("refuse une requête rejouée plus de 5 minutes après", () => {
    assert.equal(verify(DOC.body, good, NOW + 10 * 60_000), false);
  });
});
