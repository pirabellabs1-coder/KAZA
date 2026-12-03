// =============================================================================
// Kaabo — Server actions Wallet & demandes de retrait
// - Demande de retrait (locataire/proprio/agence)
// - Mise à jour RIB / Mobile Money
// - Admin : approuver / refuser une demande de retrait
// =============================================================================

"use server";

import "server-only";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { paymentsLive } from "@/lib/payments/availability";
import type { SupabaseClient } from "@/lib/db/types";

import { createClient } from "@/lib/db/server";
import { createAdminClient } from "@/lib/db/admin";
import { createCardCheckout, createPayment } from "@/lib/payments";
import type { MomoCheckoutFields } from "@/lib/payments/types";
import { walletDebit, walletRefund } from "@/lib/wallet/spend";

// Commission Kaabo prélevée sur chaque retrait
const WITHDRAWAL_FEE_RATE = 0.01; // 1%
const MIN_WITHDRAWAL = 5000;

// Recharge wallet
const MIN_TOPUP = 500;
const MAX_TOPUP = 5_000_000;

// Ligne brute users (colonne role) pour le garde admin.
interface ProfileRoleRow {
  role: string | null;
}

// =============================================================================
// REQUEST WITHDRAWAL — utilisateur authentifié
// =============================================================================

const withdrawalSchema = z.object({
  amount: z
    .number()
    .positive("Montant invalide")
    .min(MIN_WITHDRAWAL, `Minimum ${MIN_WITHDRAWAL.toLocaleString("fr-FR")} FCFA`),
  method: z.enum(["BANK_TRANSFER", "MOBILE_MONEY", "CASH"]),
  destination: z
    .string()
    .min(5, "Destination trop courte")
    .max(200, "Destination trop longue"),
});

export type WithdrawalInput = z.infer<typeof withdrawalSchema>;

export async function requestWithdrawal(
  input: WithdrawalInput,
): Promise<{ success: boolean; error?: string }> {
  const parsed = withdrawalSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Données invalides",
    };
  }

  // Loose cast : tables wallet hors types générés Supabase.
  const supabase = (await createClient()) as unknown as SupabaseClient;
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "Non authentifié" };

  // Vérifie le solde et l'état du wallet
  const { data: wallet } = await supabase
    .from("user_wallets")
    .select("balance_fcfa, is_frozen")
    .eq("user_id", user.id)
    .maybeSingle();

  if (!wallet) {
    return {
      success: false,
      error:
        "Votre wallet est vide. Vous pourrez demander un retrait dès le premier paiement reçu.",
    };
  }
  if (wallet.is_frozen) {
    return {
      success: false,
      error: "Wallet gelé. Contactez le support Kaabo.",
    };
  }

  const balance = Number(wallet.balance_fcfa);
  if (parsed.data.amount > balance) {
    return {
      success: false,
      error: `Solde insuffisant. Disponible : ${balance.toLocaleString("fr-FR")} FCFA`,
    };
  }

  const fee = Math.round(parsed.data.amount * WITHDRAWAL_FEE_RATE);
  const netAmount = parsed.data.amount - fee;

  // 1) Bloque le montant brut AVANT de créer la demande, de façon atomique
  //    (RPC `wallet_debit` : verrou + vérif gel/solde + insertion négative).
  //    Empêche les demandes répétées au-delà du solde réel. Le débit RLS direct
  //    précédent était silencieusement rejeté → les fonds n'étaient jamais bloqués.
  const block = await walletDebit({
    userId: user.id,
    amountFcfa: parsed.data.amount,
    type: "PAYOUT_REQUESTED",
    description: `Blocage pour demande de retrait ${parsed.data.method} → ${parsed.data.destination}`,
    referenceId: null,
  });
  if (!block.ok) {
    return { success: false, error: block.error };
  }

  // 2) Crée la demande de retrait. Si l'insert échoue APRÈS le blocage,
  //    restitue les fonds pour ne pas léser l'utilisateur.
  const { error: insertError } = await supabase
    .from("withdrawal_requests")
    .insert({
      user_id: user.id,
      amount_fcfa: parsed.data.amount,
      method: parsed.data.method,
      destination: parsed.data.destination,
      fee_fcfa: fee,
      net_amount_fcfa: netAmount,
      status: "PENDING",
    });
  if (insertError) {
    await walletRefund(
      user.id,
      parsed.data.amount,
      "Annulation blocage retrait — échec création de la demande",
    );
    return { success: false, error: insertError.message };
  }

  revalidatePath("/owner/wallet");
  revalidatePath("/agency/wallet");
  revalidatePath("/admin/payouts");
  return { success: true };
}

// =============================================================================
// RECHARGE WALLET (TOP-UP) par Mobile Money / FedaPay
// — initialise un checkout provider ; le wallet est crédité par le webhook
//   au passage du paiement à COMPLETED (purpose = WALLET_TOPUP).
// =============================================================================

export interface TopUpResult {
  success: boolean;
  error?: string;
  paymentId?: string;
  reference?: string;
}

export async function initiateWalletTopUp(
  amount: number,
  momo: MomoCheckoutFields,
): Promise<TopUpResult> {
  // Recharge du solde Kaabo (payer ensuite des services Kaabo) : ouverte dès
  // que les paiements sont actifs. Les paiements versés à des tiers (loyer,
  // caution, acompte, frais partagés) restent soumis à ESCROW_ENABLED.
  if (!paymentsLive()) return { success: false, error: "La recharge du solde n'est pas encore disponible." };
  const value = Math.round(Number(amount) || 0);
  if (value < MIN_TOPUP) {
    return {
      success: false,
      error: `Montant minimum : ${MIN_TOPUP.toLocaleString("fr-FR")} FCFA`,
    };
  }
  if (value > MAX_TOPUP) {
    return { success: false, error: "Montant trop élevé." };
  }
  if (!momo?.phone?.trim() || !momo?.network) {
    return { success: false, error: "Opérateur et numéro Mobile Money requis." };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "Non authentifié" };

  try {
    const result = await createPayment({
      amount: value,
      currency: "XOF",
      description: `Recharge Kaabo Wallet — ${value.toLocaleString("fr-FR")} FCFA`,
      customerEmail: user.email ?? "",
      customerPhone: momo.phone,
      network: momo.network,
      countryCode: momo.countryCode ?? "BJ",
      metadata: { user_id: user.id, kind: "wallet_topup" },
    });

    const admin = createAdminClient() as unknown as SupabaseClient;
    const { data: payment, error: insertErr } = await admin
      .from("payments")
      .insert({
        user_id: user.id,
        rental_id: null,
        amount: value,
        payment_method: "MOBILE_MONEY",
        transaction_id: result.providerPaymentId,
        status: "PENDING",
        purpose: "WALLET_TOPUP",
      })
      .select("id")
      .single();
    if (insertErr || !payment) {
      console.error(
        "[wallet] insert payment topup echec:",
        insertErr?.message,
      );
      return { success: false, error: "Impossible d'initier la recharge." };
    }

    return {
      success: true,
      paymentId: payment.id,
      reference: result.providerPaymentId,
    };
  } catch (err) {
    console.error("[wallet] topup checkout echec:", err);
    return {
      success: false,
      error: err instanceof Error ? err.message : "Erreur lors de la recharge.",
    };
  }
}

/**
 * Recharge du solde par carte bancaire (Visa / Mastercard) : renvoie l'adresse
 * de la page sécurisée FeexPay. Au retour, /paiement/retour vérifie le statut
 * auprès du prestataire avant de créditer le solde.
 */
export async function initiateWalletTopUpCard(
  amount: number,
): Promise<{ success: boolean; checkoutUrl?: string; error?: string }> {
  if (!paymentsLive()) return { success: false, error: "La recharge du solde n'est pas encore disponible." };
  const value = Math.round(Number(amount) || 0);
  if (value < MIN_TOPUP) {
    return { success: false, error: `Montant minimum : ${MIN_TOPUP.toLocaleString("fr-FR")} FCFA` };
  }
  if (value > MAX_TOPUP) return { success: false, error: "Montant trop élevé." };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "Non authentifié" };

  const admin = createAdminClient() as unknown as SupabaseClient;
  const { data: payment, error: insertErr } = await admin
    .from("payments")
    .insert({
      user_id: user.id,
      rental_id: null,
      amount: value,
      payment_method: "CARD",
      status: "PENDING",
      purpose: "WALLET_TOPUP",
    })
    .select("id")
    .single();
  if (insertErr || !payment) return { success: false, error: "Impossible d'initier la recharge." };

  const site = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://immo-kaabo.com").replace(/\/$/, "");
  try {
    const result = await createCardCheckout({
      amount: value,
      currency: "XOF",
      description: `Recharge du solde Kaabo — ${value.toLocaleString("fr-FR")} FCFA`,
      customerEmail: user.email ?? "",
      firstName: (user.user_metadata?.first_name as string | undefined) ?? undefined,
      lastName: (user.user_metadata?.last_name as string | undefined) ?? undefined,
      metadata: { user_id: user.id, kind: "wallet_topup", payment_id: payment.id },
      returnUrl: `${site}/paiement/retour?p=${payment.id}`,
      cancelUrl: `${site}/paiement/retour?p=${payment.id}&annule=1`,
    });
    await admin.from("payments").update({ transaction_id: result.providerPaymentId }).eq("id", payment.id);
    return { success: true, checkoutUrl: result.checkoutUrl };
  } catch (err) {
    await admin.from("payments").update({ status: "FAILED" }).eq("id", payment.id);
    console.error("[wallet] recharge carte:", err);
    return { success: false, error: err instanceof Error ? err.message : "Paiement par carte indisponible." };
  }
}

// =============================================================================
// UPDATE BANK DETAILS — utilisateur authentifié
// =============================================================================

const bankDetailsSchema = z.object({
  iban: z.string().optional(),
  bankName: z.string().optional(),
  mobileMoneyNumber: z.string().optional(),
  mobileMoneyProvider: z.string().optional(),
});

export type BankDetailsInput = z.infer<typeof bankDetailsSchema>;

export async function updateBankDetails(
  input: BankDetailsInput,
): Promise<{ success: boolean; error?: string }> {
  const parsed = bankDetailsSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: "Données invalides" };
  }

  // Loose cast : tables wallet hors types générés Supabase.
  const supabase = (await createClient()) as unknown as SupabaseClient;
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "Non authentifié" };

  const { error } = await supabase.from("user_wallets").upsert(
    {
      user_id: user.id,
      iban: parsed.data.iban?.trim() || null,
      bank_name: parsed.data.bankName?.trim() || null,
      mobile_money_number: parsed.data.mobileMoneyNumber?.trim() || null,
      mobile_money_provider: parsed.data.mobileMoneyProvider?.trim() || null,
    },
    { onConflict: "user_id" },
  );
  if (error) return { success: false, error: error.message };

  revalidatePath("/owner/wallet");
  revalidatePath("/agency/wallet");
  return { success: true };
}

// =============================================================================
// ADMIN — approuver une demande
// =============================================================================

async function requireAdmin(): Promise<
  | { ok: true; userId: string }
  | { ok: false; error: string }
> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Non authentifié" };

  const { data: profile } = await supabase
    .from("users")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();
  if ((profile as ProfileRoleRow | null)?.role !== "ADMIN") {
    return { ok: false, error: "Admin uniquement" };
  }
  return { ok: true, userId: user.id };
}

export async function approveWithdrawal(
  id: string,
  reference?: string,
): Promise<{ success: boolean; error?: string }> {
  const guard = await requireAdmin();
  if (!guard.ok) return { success: false, error: guard.error };

  // Loose cast : tables wallet hors types générés Supabase.
  const supabase = (await createClient()) as unknown as SupabaseClient;
  const { data: w } = await supabase
    .from("withdrawal_requests")
    .select("user_id, amount_fcfa, status")
    .eq("id", id)
    .maybeSingle();
  if (!w) return { success: false, error: "Demande introuvable" };
  if (w.status !== "PENDING") {
    return { success: false, error: "Demande déjà traitée" };
  }

  // Garde atomique anti double-débit : l'UPDATE n'aboutit que si la demande
  // est ENCORE en PENDING. Deux appels concurrents → un seul met à jour une ligne.
  const { data: updatedRows, error: updateError } = await supabase
    .from("withdrawal_requests")
    .update({
      status: "COMPLETED",
      processed_at: new Date().toISOString(),
      processed_by: guard.userId,
      reference: reference ?? null,
    })
    .eq("id", id)
    .eq("status", "PENDING")
    .select("id");
  if (updateError) return { success: false, error: updateError.message };
  if (!updatedRows || updatedRows.length === 0) {
    return { success: false, error: "Demande déjà traitée (conflit)." };
  }

  // Marque la sortie effective via le client SERVICE-ROLE (bypass RLS : le
  // user_id de la ligne ≠ admin, un client RLS serait rejeté). Montant 0 car
  // les fonds ont DÉJÀ été déduits lors du PAYOUT_REQUESTED (pas de double-débit).
  const admin = createAdminClient() as unknown as SupabaseClient;
  const { error: txError } = await admin.from("wallet_transactions").insert({
    user_id: w.user_id,
    type: "PAYOUT_PROCESSED",
    amount_fcfa: 0,
    description: `Retrait traité ${reference ?? ""}`.trim(),
    reference_id: id,
  });
  if (txError) {
    console.error("[wallet] approveWithdrawal trace echec:", txError.message);
    return { success: false, error: txError.message };
  }

  revalidatePath("/admin/payouts");
  revalidatePath("/owner/wallet");
  revalidatePath("/agency/wallet");
  return { success: true };
}

// =============================================================================
// ADMIN — refuser une demande (restitue le montant au wallet)
// =============================================================================

export async function rejectWithdrawal(
  id: string,
  reason: string,
): Promise<{ success: boolean; error?: string }> {
  if (!reason || reason.trim().length < 3) {
    return { success: false, error: "Motif du refus requis (3 caractères min.)" };
  }

  const guard = await requireAdmin();
  if (!guard.ok) return { success: false, error: guard.error };

  // Loose cast : tables wallet hors types générés Supabase.
  const supabase = (await createClient()) as unknown as SupabaseClient;
  const { data: w } = await supabase
    .from("withdrawal_requests")
    .select("user_id, amount_fcfa, status")
    .eq("id", id)
    .maybeSingle();
  if (!w) return { success: false, error: "Demande introuvable" };
  if (w.status !== "PENDING") {
    return { success: false, error: "Demande déjà traitée" };
  }

  // Garde atomique : un seul refus possible même en concurrence.
  const { data: updatedRows, error: updateError } = await supabase
    .from("withdrawal_requests")
    .update({
      status: "REJECTED",
      processed_at: new Date().toISOString(),
      processed_by: guard.userId,
      notes: reason.trim(),
    })
    .eq("id", id)
    .eq("status", "PENDING")
    .select("id");
  if (updateError) return { success: false, error: updateError.message };
  if (!updatedRows || updatedRows.length === 0) {
    return { success: false, error: "Demande déjà traitée (conflit)." };
  }

  // Restitue le montant initialement bloqué (positif) via le client SERVICE-ROLE
  // (bypass RLS : le user_id de la ligne ≠ admin). SANS ça, après le blocage réel
  // des fonds au request, un refus ne rendrait jamais l'argent à l'utilisateur.
  const admin = createAdminClient() as unknown as SupabaseClient;
  const { error: txError } = await admin.from("wallet_transactions").insert({
    user_id: w.user_id,
    type: "ADJUSTMENT",
    amount_fcfa: Number(w.amount_fcfa),
    description: `Restitution suite refus demande retrait : ${reason.trim()}`,
    reference_id: id,
  });
  if (txError) {
    console.error("[wallet] rejectWithdrawal restitution echec:", txError.message);
    return { success: false, error: txError.message };
  }

  revalidatePath("/admin/payouts");
  revalidatePath("/owner/wallet");
  revalidatePath("/agency/wallet");
  return { success: true };
}
