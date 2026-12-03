"use client";

// =============================================================================
// Validation / rejet d'une annonce depuis la file de modération (Lot 2, C4).
// Affiche le résultat de l'analyse anti-fraude ; une annonce « suspecte » ou
// non analysée ne se valide qu'avec une confirmation explicite, revérifiée
// côté serveur (approveProperty). Aucun rejet automatique : le modérateur décide.
// =============================================================================

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Ban, CheckCircle2, Loader2, ShieldAlert, ShieldCheck, ShieldQuestion } from "lucide-react";

import { approveProperty, rejectProperty } from "@/actions/admin";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast-helper";

export interface ModerationVerification {
  status: string;
  verdict: "OK" | "A_VERIFIER" | "SUSPECT" | null;
  riskScore: number | null;
  rulesVersion: string | null;
  /** Annonce modifiée (texte, photos, vidéo) depuis l'analyse. */
  stale?: boolean;
  findings: { level: "warning" | "danger"; title: string; detail: string }[];
}

export function VerificationBadge({ verification }: { verification: ModerationVerification | null }) {
  if (!verification || verification.status === "PENDING" || verification.status === "RUNNING") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700">
        <ShieldQuestion className="size-3" aria-hidden />
        {verification ? "Analyse en cours" : "Non analysée"}
      </span>
    );
  }
  if (verification.status === "ERROR") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
        <ShieldQuestion className="size-3" aria-hidden />
        Analyse indisponible
      </span>
    );
  }
  const score = verification.riskScore ?? 0;
  if (verification.stale) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
        <ShieldQuestion className="size-3" aria-hidden />
        Analyse à refaire (annonce modifiée)
      </span>
    );
  }
  if (verification.verdict === "SUSPECT") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-red-200 bg-red-50 px-2 py-0.5 text-[11px] font-semibold text-red-700">
        <ShieldAlert className="size-3" aria-hidden />
        Suspecte · {score}/100
      </span>
    );
  }
  if (verification.verdict === "A_VERIFIER") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
        <AlertTriangle className="size-3" aria-hidden />
        À vérifier · {score}/100
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
      <ShieldCheck className="size-3" aria-hidden />
      Aucun signal · {score}/100
    </span>
  );
}

export function ModerationActions({
  propertyId,
  title,
  ownerName,
  verification,
  needsConfirmation,
}: {
  propertyId: string;
  title: string;
  ownerName: string;
  verification: ModerationVerification | null;
  /** Calculé côté serveur avec la même règle que approveProperty. */
  needsConfirmation: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [mode, setMode] = useState<"approve" | "reject" | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [reason, setReason] = useState("");

  function close() {
    setMode(null);
    setConfirmed(false);
    setReason("");
  }

  function approve() {
    startTransition(async () => {
      const res = await approveProperty({
        propertyId,
        propertyTitle: title,
        ownerEmail: "",
        ownerName,
        confirmSuspect: needsConfirmation ? confirmed : undefined,
      });
      if (!res.success) {
        toast.error(res.error ?? "Validation impossible.");
        return;
      }
      toast.success(res.emailSent ? "Annonce publiée, propriétaire prévenu par e-mail." : "Annonce publiée.");
      close();
      router.refresh();
    });
  }

  function reject() {
    startTransition(async () => {
      const res = await rejectProperty({ propertyId, propertyTitle: title, ownerEmail: "", ownerName, reason: reason.trim() });
      if (!res.success) {
        toast.error(res.error ?? "Rejet impossible.");
        return;
      }
      toast.success("Annonce rejetée : le propriétaire peut la corriger et la soumettre à nouveau.");
      close();
      router.refresh();
    });
  }

  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <Button className="w-full bg-kaza-green text-white hover:bg-kaza-green/90" onClick={() => setMode("approve")} disabled={pending}>
          <CheckCircle2 className="mr-1 size-4" />
          Valider
        </Button>
        <Button
          variant="outline"
          className="w-full border-red-200 text-red-600 hover:bg-red-50 hover:text-red-700"
          onClick={() => setMode("reject")}
          disabled={pending}
        >
          <Ban className="mr-1 size-4" />
          Rejeter
        </Button>
      </div>

      <Dialog open={mode === "approve"} onOpenChange={(o) => !o && close()}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="font-heading text-kaza-navy">Valider la publication</DialogTitle>
            <DialogDescription>{title}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm">
              <span className="text-muted-foreground">Analyse anti-fraude :</span>
              <VerificationBadge verification={verification} />
            </div>
            {verification && verification.findings.length > 0 && (
              <ul className="max-h-56 space-y-1.5 overflow-y-auto rounded-lg border p-3 text-sm">
                {verification.findings.map((f, i) => (
                  <li key={i} className="flex gap-2">
                    <span className={f.level === "danger" ? "text-red-600" : "text-amber-600"} aria-hidden>
                      ●
                    </span>
                    <span>
                      <span className="font-medium">{f.title}</span>
                      <span className="block text-xs text-muted-foreground">{f.detail}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {verification?.rulesVersion && (
              <p className="text-xs text-muted-foreground">Règles : {verification.rulesVersion}</p>
            )}
            {needsConfirmation && (
              <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 accent-kaza-navy"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                <span>
                  {verification?.verdict === "SUSPECT" && !verification.stale
                    ? "J'ai vérifié ces signaux et je valide la publication."
                    : "L'analyse est indisponible, incomplète ou antérieure à une modification : j'ai vérifié l'annonce moi-même et je valide la publication."}
                </span>
              </label>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={close} disabled={pending}>
              Annuler
            </Button>
            <Button
              className="bg-kaza-green text-white hover:bg-kaza-green/90"
              onClick={approve}
              disabled={pending || (needsConfirmation && !confirmed)}
            >
              {pending && <Loader2 className="mr-1 size-4 animate-spin" />}
              Valider et publier
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={mode === "reject"} onOpenChange={(o) => !o && close()}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="font-heading text-kaza-navy">Rejeter l&apos;annonce</DialogTitle>
            <DialogDescription>
              Le motif est envoyé au propriétaire, qui pourra corriger et soumettre à nouveau.
            </DialogDescription>
          </DialogHeader>
          <label className="block text-sm">
            <span className="mb-1 block font-medium">Motif du rejet</span>
            <textarea
              className="min-h-24 w-full rounded-lg border p-2 text-sm focus:border-kaza-blue focus:outline-none"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={1000}
              placeholder="Ex. Photos ne correspondant pas au logement décrit."
            />
          </label>
          <DialogFooter>
            <Button variant="outline" onClick={close} disabled={pending}>
              Annuler
            </Button>
            <Button variant="destructive" onClick={reject} disabled={pending || reason.trim().length < 3}>
              {pending && <Loader2 className="mr-1 size-4 animate-spin" />}
              Rejeter
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
