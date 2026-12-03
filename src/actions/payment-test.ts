"use server";

/**
 * Paiement de test (mise en service du prestataire Mobile Money).
 *
 * Sert à valider la chaîne complète avec un vrai paiement du plus petit
 * montant : demande au prestataire, validation sur le téléphone, vérification
 * du statut, notification (webhook), écriture en base.
 *
 * Garde-fous :
 *  - actif seulement si PAYMENT_TEST_TOKEN est défini (sinon tout est refusé) ;
 *  - il faut être connecté ET présenter le jeton du lien ;
 *  - le montant est fixé ici, côté serveur : le navigateur ne peut pas le changer ;
 *  - 3 tentatives par heure et par compte.
 * L'argent arrive sur le compte marchand Kaabo. Aucun service n'est activé par
 * ce paiement (objet « PAYMENT_TEST »).
 */

import { createAdminClient } from "@/lib/db/admin";
import { createClient } from "@/lib/db/server";
import { createPayment, PaymentProviderError } from "@/lib/payments";
import { paymentsConfigured } from "@/lib/payments/availability";
import { isPaymentTestToken } from "@/lib/payments/test-token";
import { rateLimit, TOO_MANY } from "@/lib/security/rate-limit";

const TEST_AMOUNT_FCFA = 500;

export async function startTestPayment(input: {
  token: string;
  network: string;
  phone: string;
}): Promise<{ success: true; paymentId: string; amount: number } | { success: false; error: string }> {
  if (!isPaymentTestToken(input.token)) return { success: false, error: "Lien de test invalide ou désactivé." };
  if (!paymentsConfigured()) return { success: false, error: "Aucun prestataire de paiement n'est configuré." };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "Connectez-vous pour lancer le paiement de test." };

  const phone = (input.phone ?? "").trim();
  if (phone.replace(/\D/g, "").length < 8) return { success: false, error: "Numéro de téléphone invalide." };
  if (!["MTN", "MOOV", "CELTIIS"].includes(input.network)) return { success: false, error: "Opérateur invalide." };
  if (!(await rateLimit("payment-test", 3, 3_600_000, user.id))) return { success: false, error: TOO_MANY };

  try {
    const result = await createPayment({
      amount: TEST_AMOUNT_FCFA,
      currency: "XOF",
      description: "Paiement de test Kaabo",
      customerEmail: user.email ?? "",
      customerPhone: phone,
      network: input.network,
      countryCode: "BJ",
      metadata: { user_id: user.id, purpose: "PAYMENT_TEST" },
    });

    const { data: payment, error } = await createAdminClient()
      .from("payments")
      .insert({
        rental_id: null,
        user_id: user.id,
        amount: TEST_AMOUNT_FCFA,
        payment_method: "MOBILE_MONEY",
        transaction_id: result.providerPaymentId,
        status: "PENDING",
        purpose: "PAYMENT_TEST",
      })
      .select("id")
      .single();
    if (error || !payment) {
      console.error("[payment-test] enregistrement:", error?.message);
      return {
        success: false,
        error:
          "La demande est partie chez FeexPay mais n'a pas pu être enregistrée. Ne validez pas sur votre téléphone et prévenez l'équipe technique.",
      };
    }
    return { success: true, paymentId: (payment as { id: string }).id, amount: TEST_AMOUNT_FCFA };
  } catch (err) {
    const message = err instanceof PaymentProviderError ? err.message : "Erreur inattendue.";
    console.error("[payment-test]", message);
    return { success: false, error: `Le prestataire a refusé la demande : ${message.slice(0, 300)}` };
  }
}
