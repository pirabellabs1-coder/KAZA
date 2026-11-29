import type { Metadata } from "next";

import { PaymentReturn } from "./payment-return";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Paiement",
  robots: { index: false, follow: false },
};

/**
 * Retour après un paiement par carte sur la page sécurisée FeexPay. Le statut
 * n'est jamais déduit de l'adresse de retour : il est vérifié auprès du
 * prestataire (checkPaymentStatus) avant d'afficher un succès.
 */
export default async function PaymentReturnPage({
  searchParams,
}: {
  searchParams: Promise<{ p?: string; annule?: string }>;
}) {
  const { p, annule } = await searchParams;
  return (
    <div className="mx-auto max-w-md p-4 sm:p-8">
      <PaymentReturn paymentId={p ?? ""} cancelled={annule === "1"} />
    </div>
  );
}
