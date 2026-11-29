/**
 * Finance admin contre une vraie base (Postgres de test, jamais la prod) :
 * les requêtes de src/lib/queries/admin-finance.ts lisent les bonnes colonnes
 * et une recharge de portefeuille n'entre pas dans le revenu.
 *   set -a; . ./.env.local; set +a
 *   npx tsx --conditions=react-server --test tests/payments/admin-finance.db.test.ts
 * Crée quelques lignes marquées TAG puis les supprime.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { getPool } from "../../src/lib/db/pool";
import { summarizeFinance } from "../../src/lib/finance/platform-finance";
import { getEscrowHeldFcfa, loadFinanceSources } from "../../src/lib/queries/admin-finance";

const TAG = `TEST-FIN-${Date.now()}`;
const SINCE = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

async function snapshot() {
  const { sources, missing } = await loadFinanceSources(SINCE);
  return { f: summarizeFinance(sources, SINCE, new Date()), missing };
}

describe("loadFinanceSources (base de test)", () => {
  let before0: Awaited<ReturnType<typeof snapshot>>;

  before(async () => {
    before0 = await snapshot();
    const pool = getPool();
    const user = (await pool.query<{ id: string }>(`SELECT id FROM users ORDER BY created_at LIMIT 1`)).rows[0].id;
    const property = (await pool.query<{ id: string }>(`SELECT id FROM properties ORDER BY created_at LIMIT 1`)).rows[0].id;

    // Deux recharges confirmées de 500 F (cas de la prod au 29/11) + une en attente.
    for (const [i, status] of [[1, "COMPLETED"], [2, "COMPLETED"], [3, "PENDING"]] as const) {
      await pool.query(
        `INSERT INTO payments (user_id, amount, payment_method, status, purpose, transaction_id, payment_date)
         VALUES ($1, 500, 'MOBILE_MONEY', $2, 'WALLET_TOPUP', $3, NOW())`,
        [user, status, `${TAG}-${i}`],
      );
    }
    // Deux boosts payants (revenu), dont un annulé : le débit n'est pas remboursé.
    for (const status of ["ACTIVE", "CANCELLED"]) {
      await pool.query(
        `INSERT INTO property_boosts (property_id, user_id, plan, amount, ends_at, status)
         VALUES ($1, $2, $3, 1500, NOW() + INTERVAL '7 days', $4)`,
        [property, user, TAG, status],
      );
    }
    // Ventes : une conclue (commission 30 000 > acompte 20 000 → 20 000 gardés),
    // une seulement réservée (acompte bloqué, pas encore un revenu).
    for (const [status, closed] of [["CLOSED", "NOW()"], ["DEPOSIT_PAID", "NULL"]] as const) {
      await pool.query(
        `INSERT INTO property_offers (property_id, buyer_id, amount_fcfa, deposit_fcfa, commission_fcfa, status, deposit_paid_at, closed_at, message)
         VALUES ($1, $2, 1000000, 20000, 30000, $3, NOW(), ${closed}, $4)`,
        [property, user, status, TAG],
      );
    }
    // Un remboursement approuvé, un reversement payé.
    await pool.query(
      `INSERT INTO refund_requests (user_id, reason, amount, status, resolved_at)
       VALUES ($1, $2, 4000, 'APPROVED', NOW())`,
      [user, TAG],
    );
    await pool.query(
      `INSERT INTO withdrawal_requests (user_id, amount_fcfa, method, destination, status, net_amount_fcfa, processed_at, reference)
       VALUES ($1, 10000, 'MOBILE_MONEY', '00000000', 'COMPLETED', 9800, NOW(), $2)`,
      [user, TAG],
    );
  });

  after(async () => {
    const pool = getPool();
    await pool.query(`DELETE FROM payments WHERE transaction_id LIKE $1`, [`${TAG}%`]);
    await pool.query(`DELETE FROM property_boosts WHERE plan = $1`, [TAG]);
    await pool.query(`DELETE FROM property_offers WHERE message = $1`, [TAG]);
    await pool.query(`DELETE FROM refund_requests WHERE reason = $1`, [TAG]);
    await pool.query(`DELETE FROM withdrawal_requests WHERE reference = $1`, [TAG]);
    await pool.end();
  });

  it("lit toutes les sources sans erreur", async () => {
    const now = await snapshot();
    assert.deepEqual(now.missing, []);
    assert.deepEqual(before0.missing, []);
  });

  it("compte les recharges à part : seuls boosts et vente conclue s'ajoutent au revenu", async () => {
    const { f } = await snapshot();
    const b = before0.f;
    assert.equal(f.walletTopUpsFcfa - b.walletTopUpsFcfa, 1000);
    assert.equal(f.walletTopUpsCount - b.walletTopUpsCount, 2);
    assert.equal(f.boostsFcfa - b.boostsFcfa, 3000);
    assert.equal(f.saleCommissionsFcfa - b.saleCommissionsFcfa, 20000);
    assert.equal(f.platformRevenueFcfa - b.platformRevenueFcfa, 23000);
    assert.equal(f.refundsFcfa - b.refundsFcfa, 4000);
    assert.equal(f.payoutsFcfa - b.payoutsFcfa, 9800);
  });

  it("lit le séquestre", async () => {
    const held = await getEscrowHeldFcfa();
    assert.equal(typeof held, "number");
  });
});
