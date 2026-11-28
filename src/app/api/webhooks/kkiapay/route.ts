import "server-only";

import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@/lib/db/types";

import { parseWebhook, getPaymentStatus } from "@/lib/payments";
import { createAdminClient } from "@/lib/db/admin";
import {
  applyPaymentStatus,
  FINAL_STATUSES,
  type FulfillablePayment,
} from "@/lib/payments/fulfill";

// =============================================================================
// Webhook KkiaPay
// =============================================================================
// KkiaPay declenche le paiement cote client (widget) puis notifie ce webhook.
// On NE fait PAS confiance au payload : on RE-VERIFIE via l'API KkiaPay
// (POST /transactions/status). Idempotent.
//
// Securite : KkiaPay signe ses webhooks via l'en-tete `x-kkiapay-secret`
// (egal au secret webhook configure dans le dashboard). On le controle si
// KKIAPAY_WEBHOOK_SECRET est defini ; la re-verification API reste la source
// de verite dans tous les cas.
// =============================================================================

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const webhookSecret = process.env.KKIAPAY_WEBHOOK_SECRET;
  if (webhookSecret) {
    const provided = req.headers.get("x-kkiapay-secret");
    if (provided !== webhookSecret) {
      console.warn("[webhook:kkiapay] secret webhook invalide");
      return NextResponse.json({ error: "Non autorise" }, { status: 401 });
    }
  }

  const rawBody = await req.text();

  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Corps JSON invalide" }, { status: 400 });
  }

  let event;
  try {
    event = parseWebhook(parsedBody, "kkiapay");
  } catch (err) {
    console.error("[webhook:kkiapay] parse echec:", err);
    return NextResponse.json({ error: "Evenement invalide" }, { status: 400 });
  }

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
      `[webhook:kkiapay] paiement introuvable (tx=${event.paymentId})`,
    );
    return NextResponse.json({ received: true, ignored: true });
  }

  if (FINAL_STATUSES.has((payment as { status: string }).status)) {
    return NextResponse.json({ received: true, idempotent: true });
  }

  // Le statut appliqué vient TOUJOURS d'une vérification auprès du
  // prestataire, jamais du seul contenu de la notification reçue. Si la
  // vérification échoue, on ne change rien et on demande un nouvel essai.
  let authoritativeStatus;
  try {
    const verified = await getPaymentStatus(event.paymentId, "kkiapay");
    authoritativeStatus = verified.status;
    const expected = Number((payment as { amount: number | null }).amount ?? 0);
    const paid = Number(verified.amount ?? 0);
    const success = ["succeeded", "held_in_escrow", "released"].includes(verified.status);
    if (success && expected > 0 && paid > 0 && Math.abs(paid - expected) > 1) {
      console.error(
        `[webhook:kkiapay] montant inattendu (ref=${event.paymentId}, attendu=${expected}, reçu=${paid}) : paiement non validé`,
      );
      return NextResponse.json({ received: true, ignored: "amount_mismatch" });
    }
  } catch (err) {
    console.error("[webhook:kkiapay] re-verification statut echec:", err);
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
