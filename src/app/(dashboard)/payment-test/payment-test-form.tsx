"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";

import { checkPaymentStatus } from "@/actions/payments";
import { startTestPayment } from "@/actions/payment-test";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type Phase = "form" | "waiting" | "succeeded" | "failed" | "timeout";

const NETWORKS = [
  { value: "MTN", label: "MTN MoMo" },
  { value: "MOOV", label: "Moov Money" },
  { value: "CELTIIS", label: "Celtiis Cash" },
];

export function PaymentTestForm({ token }: { token: string }) {
  const [network, setNetwork] = useState("MTN");
  const [phone, setPhone] = useState("");
  const [phase, setPhase] = useState<Phase>("form");
  const [error, setError] = useState<string | null>(null);
  const [paymentId, setPaymentId] = useState<string | null>(null);
  const [checks, setChecks] = useState(0);
  const [isPending, startTransition] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Le succès n'est affiché qu'après confirmation du prestataire, vérifiée
  // côté serveur : jamais sur la seule foi de cette page.
  useEffect(() => {
    if (phase !== "waiting" || !paymentId) return;
    let cancelled = false;
    let count = 0;
    const tick = async () => {
      if (cancelled) return;
      count += 1;
      setChecks(count);
      const res = await checkPaymentStatus(paymentId);
      if (cancelled) return;
      if (res.status === "succeeded") return setPhase("succeeded");
      if (res.status === "failed") {
        setError(res.error ?? null);
        return setPhase("failed");
      }
      if (count >= 45) return setPhase("timeout"); // environ 3 minutes
      timer.current = setTimeout(tick, 4000);
    };
    timer.current = setTimeout(tick, 4000);
    return () => {
      cancelled = true;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [phase, paymentId]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const res = await startTestPayment({ token, network, phone });
      if (!res.success) {
        setError(res.error);
        return;
      }
      setPaymentId(res.paymentId);
      setPhase("waiting");
    });
  }

  if (phase === "succeeded") {
    return (
      <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-5 text-emerald-900">
        <p className="flex items-center gap-2 font-semibold">
          <CheckCircle2 className="size-5" aria-hidden /> Paiement confirmé par FeexPay
        </p>
        <p className="mt-2 text-sm">
          Les 500 FCFA ont été encaissés sur le compte marchand Kaabo et le paiement est enregistré comme réussi.
          Référence interne : <span className="font-mono">{paymentId}</span>
        </p>
      </div>
    );
  }

  if (phase === "failed" || phase === "timeout") {
    return (
      <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-5 text-red-900">
        <p className="flex items-center gap-2 font-semibold">
          <XCircle className="size-5" aria-hidden />
          {phase === "failed" ? "Paiement refusé ou annulé" : "Pas de confirmation après 3 minutes"}
        </p>
        <p className="mt-2 text-sm">
          {phase === "failed"
            ? (error ?? "FeexPay indique que le paiement n'a pas abouti. Aucun montant n'est enregistré comme payé.")
            : "Le paiement reste « en attente ». S'il a bien été débité, il sera confirmé par la notification de FeexPay."}{" "}
          Référence interne : <span className="font-mono">{paymentId}</span>
        </p>
        <Button type="button" variant="outline" className="mt-4" onClick={() => setPhase("form")}>
          Recommencer
        </Button>
      </div>
    );
  }

  if (phase === "waiting") {
    return (
      <div role="status" className="rounded-xl border bg-white p-5">
        <p className="flex items-center gap-2 font-semibold text-kaza-navy">
          <Loader2 className="size-5 animate-spin" aria-hidden /> Validez le paiement sur votre téléphone
        </p>
        <p className="mt-2 text-sm text-muted-foreground">
          Une demande de 500 FCFA vient d&apos;être envoyée au {phone}. Saisissez votre code Mobile Money sur le
          téléphone. Cette page vérifie le statut auprès de FeexPay toutes les 4 secondes (vérification n° {checks}).
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4 rounded-xl border bg-white p-5">
      <div>
        <Label htmlFor="pt-network">Opérateur</Label>
        <select
          id="pt-network"
          value={network}
          onChange={(e) => setNetwork(e.target.value)}
          className="mt-1.5 h-10 w-full rounded-md border border-input bg-white px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-kaza-blue"
        >
          {NETWORKS.map((n) => (
            <option key={n.value} value={n.value}>
              {n.label}
            </option>
          ))}
        </select>
      </div>
      <div>
        <Label htmlFor="pt-phone">Numéro Mobile Money (Bénin)</Label>
        <Input
          id="pt-phone"
          inputMode="tel"
          autoComplete="tel"
          placeholder="01 97 00 00 00"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          className="mt-1.5"
          required
        />
        <p className="mt-1 text-xs text-muted-foreground">10 chiffres, avec le 01 au début. L&apos;indicatif 229 est ajouté automatiquement.</p>
      </div>
      {error && (
        <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}
      <Button type="submit" disabled={isPending} className="w-full bg-kaza-navy text-white hover:bg-kaza-navy/90">
        {isPending ? <Loader2 className="mr-2 size-4 animate-spin" aria-hidden /> : null}
        Payer 500 FCFA (paiement réel)
      </Button>
    </form>
  );
}
