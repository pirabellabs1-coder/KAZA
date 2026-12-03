import { Info } from "lucide-react";

import { escrowLive, paymentsLive } from "@/lib/payments/availability";

/**
 * Bandeau d'information sur les services pas encore activés. Tant que le
 * paiement en ligne (ou le séquestre) n'est pas réellement en service, toute
 * page qui en parle l'indique clairement. Disparaît de lui-même à l'activation.
 */
export function ServiceNotice({ className = "" }: { className?: string }) {
  const payments = paymentsLive();
  const escrow = escrowLive();
  if (payments && escrow) return null;

  const message = !payments
    ? "Kaabo est en version bêta au Bénin. Le paiement en ligne, le séquestre et le portefeuille décrits sur le site ne sont pas encore activés : Kaabo n'encaisse aucune somme pour le moment."
    : "Le paiement Mobile Money est disponible pour les services Kaabo. Le séquestre et le portefeuille décrits sur le site ne sont pas encore activés.";

  return (
    <div role="note" className={`border-b border-amber-200 bg-amber-50 text-amber-900 ${className}`}>
      <p className="mx-auto flex max-w-7xl items-start gap-2 px-4 py-2 text-xs leading-relaxed sm:text-sm lg:px-8">
        <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>{message}</span>
      </p>
    </div>
  );
}
