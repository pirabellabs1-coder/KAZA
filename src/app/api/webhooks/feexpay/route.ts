import "server-only";

import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@/lib/db/types";

import { parseWebhook, verifyWebhook, getPaymentStatus } from "@/lib/payments";
import { createAdminClient } from "@/lib/db/admin";
import {
  applyPaymentStatus,
  FINAL_STATUSES,
  type FulfillablePayment,
} from "@/lib/payments/fulfill";

// =============================================================================
// Webhook FeexPay
// =============================================================================
// Fiabilite :
// - Signature HMAC verifiee SI un secret est configure (FEEXPAY_WEBHOOK_SECRET).
// - Dans tous les cas, on NE fait PAS confiance au payload : le statut est
//   RE-VERIFIE aupres de l'API FeexPay (GET status) — source de verite.
// - Idempotent : si le paiement est deja dans un etat final -> 200 sans rejouer.
// =============================================================================

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  const deliveryId = req.headers.get("x-feexpay-delivery-id");

  if (
    !verifyWebhook(rawBody, {
      signature: req.headers.get("x-feexpay-signature"),
      timestamp: req.headers.get("x-feexpay-timestamp"),
      deliveryId,
    })
  ) {
    // On journalise seulement la présence des en-têtes, jamais leur valeur.
    console.warn(
      "[webhook:feexpay] signature invalide",
      JSON.stringify({
        signature: req.headers.has("x-feexpay-signature"),
        timestamp: req.headers.has("x-feexpay-timestamp"),
        deliveryId: Boolean(deliveryId),
      }),
    );
    return NextResponse.json({ error: "Signature invalide" }, { status: 401 });
  }

  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Corps JSON invalide" }, { status: 400 });
  }

  let event;
  try {
    event = parseWebhook(parsedBody, "feexpay");
  } catch (err) {
    console.error("[webhook:feexpay] parse echec:", err);
    return NextResponse.json({ error: "Evenement invalide" }, { status: 400 });
  }

  // 3) Lookup paiement par transaction_id (= reference FeexPay).
  const admin = createAdminClient() as unknown as SupabaseClient;
  const { data: payment, error: lookupErr } = await admin
    .from("payments")
    .select(
      "id, rental_id, status, user_id, amount, purpose, subscription_plan, metadata",
    )
    .eq("transaction_id", event.paymentId)
    .single();

  if (lookupErr || !payment) {
    console.warn(
      `[webhook:feexpay] paiement introuvable (ref=${event.paymentId})`,
    );
    return NextResponse.json({ received: true, ignored: true });
  }

  // 4) Idempotence.
  if (FINAL_STATUSES.has((payment as { status: string }).status)) {
    return NextResponse.json({ received: true, idempotent: true });
  }

  // 5) Re-verification AUTORITAIRE via l'API statut (on ne fait pas confiance
  //    au payload du webhook).
  // Le statut appliqué vient TOUJOURS d'une vérification auprès du
  // prestataire, jamais du seul contenu de la notification reçue. Si la
  // vérification échoue, on ne change rien et on demande un nouvel essai.
  let authoritativeStatus;
  try {
    const verified = await getPaymentStatus(event.paymentId, "feexpay");
    authoritativeStatus = verified.status;
    const expected = Number((payment as { amount: number | null }).amount ?? 0);
    const paid = Number(verified.amount ?? 0);
    const success = ["succeeded", "held_in_escrow", "released"].includes(verified.status);
    if (success && expected > 0 && paid > 0 && Math.abs(paid - expected) > 1) {
      console.error(
        `[webhook:feexpay] montant inattendu (ref=${event.paymentId}, attendu=${expected}, reçu=${paid}) : paiement non validé`,
      );
      return NextResponse.json({ received: true, ignored: "amount_mismatch" });
    }
  } catch (err) {
    console.error("[webhook:feexpay] re-verification statut echec:", err);
    return NextResponse.json({ error: "Vérification indisponible" }, { status: 503 });
  }

  await applyPaymentStatus(
    admin,
    payment as FulfillablePayment,
    authoritativeStatus,
    event.metadata,
  );

  return NextResponse.json({ received: true });
}
