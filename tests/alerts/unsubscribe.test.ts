// Lot 2, C2 — jeton signé de désinscription des alertes.
// Lancement : npx tsx --conditions=react-server --test tests/alerts/unsubscribe.test.ts
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  alertsUnsubscribeConfigured,
  unsubscribeLinks,
  unsubscribeToken,
  verifyUnsubscribeToken,
} from "../../src/lib/alerts/unsubscribe";

// Le secret est relu à chaque appel : le fixer ici suffit.
process.env.ALERTS_UNSUBSCRIBE_SECRET = "test-secret-de-test-tres-long-0123456789abcdef";

const A = "0f8fad5b-d9cb-469f-a165-70867728950e";
const B = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

describe("jeton de désinscription", () => {
  it("un jeton valide est accepté", () => {
    assert.equal(alertsUnsubscribeConfigured(), true);
    assert.equal(verifyUnsubscribeToken(A, unsubscribeToken(A)), true);
  });

  it("refusé : autre utilisateur, jeton modifié, valeurs absentes ou mal formées", () => {
    const t = unsubscribeToken(A)!;
    assert.equal(verifyUnsubscribeToken(B, t), false);
    assert.equal(verifyUnsubscribeToken(A, t.slice(0, -1) + (t.endsWith("A") ? "B" : "A")), false);
    assert.equal(verifyUnsubscribeToken(A, ""), false);
    assert.equal(verifyUnsubscribeToken(null, t), false);
    assert.equal(verifyUnsubscribeToken("pas-un-uuid", t), false);
    assert.equal(unsubscribeToken("pas-un-uuid"), null);
  });

  it("liens de confirmation et de désinscription en un clic", () => {
    const l = unsubscribeLinks(A)!;
    assert.match(l.page, /\/alertes\/desinscription\?u=/);
    assert.match(l.oneClick, /\/api\/alerts\/unsubscribe\?u=/);
  });

  it("sans secret (ou secret trop court) : aucun lien, aucun jeton accepté", () => {
    const t = unsubscribeToken(A);
    process.env.ALERTS_UNSUBSCRIBE_SECRET = "court";
    assert.equal(alertsUnsubscribeConfigured(), false);
    assert.equal(unsubscribeLinks(A), null);
    assert.equal(verifyUnsubscribeToken(A, t), false);
  });
});
