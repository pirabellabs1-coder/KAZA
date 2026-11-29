"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";

import { KaaboMark } from "@/components/brand/kaabo-logo";
import { Button } from "@/components/ui/button";
import { checkPaymentStatus } from "@/actions/payments";

type State = "checking" | "succeeded" | "failed" | "pending";

export function PaymentReturn({ paymentId, cancelled }: { paymentId: string; cancelled: boolean }) {
  const [state, setState] = useState<State>(paymentId ? "checking" : "failed");

  useEffect(() => {
    if (!paymentId) return;
    let stop = false;
    let attempts = 0;
    const tick = async () => {
      if (stop) return;
      attempts += 1;
      const res = await checkPaymentStatus(paymentId).catch(() => ({ status: "pending" as const }));
      if (stop) return;
      if (res.status === "succeeded") return setState("succeeded");
      if (res.status === "failed") return setState("failed");
      if (attempts >= 20) return setState("pending");
      setTimeout(tick, 3000);
    };
    void tick();
    return () => {
      stop = true;
    };
  }, [paymentId]);

  return (
    <div className="overflow-hidden rounded-2xl border bg-white text-center shadow-sm">
      <div className="flex items-center justify-center gap-2 bg-gradient-to-br from-kaza-navy to-[#0E2A40] px-5 py-4 text-white">
        <KaaboMark variant="white" className="size-7" />
        <p className="font-heading font-bold">Kaabo Pay</p>
      </div>
      <div className="flex flex-col items-center gap-3 p-6" role="status" aria-live="polite">
        {state === "checking" && (
          <>
            <Loader2 className="size-10 animate-spin text-kaza-blue" aria-hidden />
            <p className="font-semibold text-foreground">Vérification du paiement auprès de FeexPay…</p>
          </>
        )}
        {state === "succeeded" && (
          <>
            <CheckCircle2 className="size-12 text-kaza-green" aria-hidden />
            <p className="font-heading text-lg font-bold text-foreground">Paiement confirmé</p>
            <p className="text-sm text-muted-foreground">Votre solde Kaabo a été crédité.</p>
          </>
        )}
        {state === "failed" && (
          <>
            <XCircle className="size-12 text-destructive" aria-hidden />
            <p className="font-heading text-lg font-bold text-foreground">
              {cancelled ? "Paiement annulé" : "Paiement non abouti"}
            </p>
            <p className="text-sm text-muted-foreground">Aucun montant n&apos;a été crédité. Vous pouvez réessayer.</p>
          </>
        )}
        {state === "pending" && (
          <>
            <Loader2 className="size-10 text-amber-500" aria-hidden />
            <p className="font-heading text-lg font-bold text-foreground">Paiement en cours de confirmation</p>
            <p className="text-sm text-muted-foreground">
              Votre solde sera crédité dès que la banque confirme le paiement. Inutile de payer à nouveau.
            </p>
          </>
        )}
        <Button asChild className="mt-2 bg-kaza-navy text-white hover:bg-kaza-navy/90">
          <Link href="/tenant/wallet">Voir mon solde</Link>
        </Button>
      </div>
    </div>
  );
}
