/**
 * Finance plateforme : une recharge de portefeuille n'est jamais un revenu.
 *   npx tsx --test tests/payments/platform-finance.test.ts
 * Calculs purs, aucune base nécessaire.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildRevenueWaterfall,
  commissionFor,
  inWindow,
  paymentPurposeLabel,
  revenueByCountry,
  revenueLines,
  summarizeFinance,
  topRevenueSources,
  type FinanceSources,
} from "../../src/lib/finance/platform-finance";

const NOW = new Date("2026-11-29T12:00:00Z");
const SINCE = new Date(NOW.getTime() - 30 * 24 * 60 * 60 * 1000);

function empty(): FinanceSources {
  return {
    rentCommissions: [],
    saleCommissions: [],
    subscriptions: [],
    boosts: [],
    refunds: [],
    payouts: [],
    walletTopUps: [],
  };
}

describe("summarizeFinance", () => {
  it("production au 29/11 : deux recharges de 500 F → 0 F de revenu, 1 000 F de recharges", () => {
    const src = empty();
    src.walletTopUps = [
      { amount: 500, date: "2026-11-28T09:00:00Z", userId: "u1" },
      { amount: 500, date: "2026-11-28T10:00:00Z", userId: "u2" },
    ];
    const f = summarizeFinance(src, SINCE, NOW);
    assert.equal(f.platformRevenueFcfa, 0);
    assert.equal(f.commissionsFcfa, 0);
    assert.equal(f.vatIncludedFcfa, 0);
    assert.equal(f.walletTopUpsFcfa, 1000);
    assert.equal(f.walletTopUpsCount, 2);
    assert.deepEqual(buildRevenueWaterfall(f), []);
    assert.deepEqual(revenueLines(src, SINCE, NOW), []);
  });

  it("additionne commissions, abonnements et boosts ; remboursements et reversements à part", () => {
    const src = empty();
    src.rentCommissions = [{ amount: 2000, date: "2026-11-20T00:00:00Z", userId: "owner" }];
    src.saleCommissions = [{ amount: "30000" as unknown as number, date: "2026-11-21T00:00:00Z", userId: "buyer" }];
    src.subscriptions = [{ amount: 5000, date: "2026-11-22T00:00:00Z", userId: "agency" }];
    src.boosts = [{ amount: 1500, date: "2026-11-23T00:00:00Z", userId: "owner" }];
    src.refunds = [{ amount: 100000, date: "2026-11-24T00:00:00Z" }];
    src.payouts = [{ amount: 98000, date: "2026-11-25T00:00:00Z" }];
    src.walletTopUps = [{ amount: 500, date: "2026-11-26T00:00:00Z" }];

    const f = summarizeFinance(src, SINCE, NOW);
    assert.equal(f.rentCommissionsFcfa, 2000);
    assert.equal(f.saleCommissionsFcfa, 30000);
    assert.equal(f.commissionsFcfa, 32000);
    assert.equal(f.platformRevenueFcfa, 38500);
    assert.equal(f.refundsFcfa, 100000);
    assert.equal(f.payoutsFcfa, 98000);
    assert.equal(f.walletTopUpsFcfa, 500);
    // TVA 18 % incluse dans un montant TTC : 38 500 × 18 / 118 ≈ 5 873.
    assert.equal(f.vatIncludedFcfa, 5873);

    const steps = buildRevenueWaterfall(f);
    assert.equal(steps.at(-1)?.type, "total");
    assert.equal(steps.at(-1)?.value, 38500);
    assert.equal(
      steps.filter((s) => s.type === "positive").reduce((a, s) => a + s.value, 0),
      38500,
    );
  });

  it("ignore les lignes hors fenêtre, sans date ou de montant nul", () => {
    const lines = inWindow(
      [
        { amount: 100, date: "2026-10-01T00:00:00Z" }, // > 30 jours
        { amount: 100, date: null },
        { amount: 0, date: "2026-11-28T00:00:00Z" },
        { amount: 100, date: "2026-12-05T00:00:00Z" }, // futur
        { amount: 100, date: "2026-11-28T00:00:00Z" },
      ],
      SINCE,
      NOW,
    );
    assert.equal(lines.length, 1);
  });
});

describe("répartitions", () => {
  const src = empty();
  src.rentCommissions = [{ amount: 2000, date: "2026-11-20T00:00:00Z", userId: "a" }];
  src.boosts = [{ amount: 1500, date: "2026-11-23T00:00:00Z", userId: "a" }];
  src.subscriptions = [
    { amount: 5000, date: "2026-11-22T00:00:00Z", userId: "b" },
    { amount: 700, date: "2026-11-22T00:00:00Z", userId: null },
  ];
  const lines = revenueLines(src, SINCE, NOW);

  it("par pays, avec « ?? » quand le pays est inconnu", () => {
    const geo = revenueByCountry(lines, (id) => ({ a: "bj", b: "TG" })[id as "a" | "b"]);
    assert.deepEqual(geo, [
      { code: "TG", revenueFcfa: 5000 },
      { code: "BJ", revenueFcfa: 3500 },
      { code: "??", revenueFcfa: 700 },
    ]);
  });

  it("top sources groupées par utilisateur", () => {
    const top = topRevenueSources(lines);
    assert.equal(top.length, 2);
    assert.deepEqual(top[0], { userId: "b", kinds: ["SUBSCRIPTION"], amount: 5000 });
    assert.deepEqual(top[1], { userId: "a", kinds: ["RENT_COMMISSION", "BOOST"], amount: 3500 });
  });
});

describe("commissionFor (colonne « Part revenue Kaabo »)", () => {
  const rates = { rentPct: 2, salePct: 3 };

  it("une recharge n'est jamais un revenu, quel que soit son statut", () => {
    for (const dbStatus of ["COMPLETED", "PENDING"]) {
      const c = commissionFor({ purpose: "WALLET_TOPUP", dbStatus, amount: 500, rates });
      assert.equal(c.commissionFcfa, 0);
      assert.match(c.commissionNote, /argent de l'utilisateur/);
    }
  });

  it("loyer en séquestre (PROCESSING) : pas encore prélevée, taux affiché", () => {
    const c = commissionFor({ purpose: "RENT", dbStatus: "PROCESSING", amount: 100000, rates });
    assert.equal(c.commissionFcfa, null);
    assert.match(c.commissionNote, /En séquestre — 2 %/);
  });

  it("loyer libéré (COMPLETED) : montant réellement retenu sur le séquestre", () => {
    const c = commissionFor({
      purpose: "RENT",
      dbStatus: "COMPLETED",
      amount: 100000,
      rates,
      escrow: { status: "RELEASED", commissionFcfa: 2000 },
    });
    assert.equal(c.commissionFcfa, 2000);
  });

  it("abonnement et boost confirmés : 100 % ; non confirmés : 0", () => {
    assert.equal(commissionFor({ purpose: "BOOST", dbStatus: "COMPLETED", amount: 1500, rates }).commissionFcfa, 1500);
    assert.equal(commissionFor({ purpose: "SUBSCRIPTION", dbStatus: "PENDING", amount: 5000, rates }).commissionFcfa, 0);
    assert.equal(commissionFor({ purpose: "SUBSCRIPTION", dbStatus: "REFUNDED", amount: 5000, rates }).commissionFcfa, 0);
  });

  it("acompte de vente : commission inconnue tant que la vente n'est pas conclue", () => {
    const c = commissionFor({ purpose: "SALE_DEPOSIT", dbStatus: "COMPLETED", amount: 1000000, rates });
    assert.equal(c.commissionFcfa, null);
    assert.match(c.commissionNote, /3 %/);
  });
});

describe("paymentPurposeLabel", () => {
  it("traduit les objets connus et garde les inconnus", () => {
    assert.equal(paymentPurposeLabel("WALLET_TOPUP"), "Recharge portefeuille");
    assert.equal(paymentPurposeLabel(null), "Loyer");
    assert.equal(paymentPurposeLabel("FOO"), "FOO");
  });
});
