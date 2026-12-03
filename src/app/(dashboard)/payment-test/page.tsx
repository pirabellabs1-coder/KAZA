import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { isPaymentTestToken } from "@/lib/payments/test-token";

import { PaymentTestForm } from "./payment-test-form";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Paiement de test",
  robots: { index: false, follow: false },
};

/**
 * Page de mise en service du paiement Mobile Money. Introuvable sans le jeton
 * du lien (paramètre `t`), et tant que PAYMENT_TEST_TOKEN n'est pas défini.
 */
export default async function PaymentTestPage({
  searchParams,
}: {
  searchParams: Promise<{ t?: string }>;
}) {
  const { t } = await searchParams;
  if (!isPaymentTestToken(t)) notFound();

  return (
    <div className="mx-auto max-w-lg space-y-5 p-4 sm:p-6">
      <div>
        <h1 className="font-heading text-2xl font-bold text-kaza-navy">Paiement de test</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Cette page sert à vérifier que le paiement Mobile Money fonctionne de bout en bout. Le paiement est{" "}
          <strong>réel</strong> : 500 FCFA seront débités du numéro saisi et crédités sur le compte marchand Kaabo
          chez FeexPay. Il n&apos;active aucun service.
        </p>
      </div>
      <PaymentTestForm token={t as string} />
    </div>
  );
}
