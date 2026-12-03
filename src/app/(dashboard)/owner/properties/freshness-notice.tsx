"use client";

// =============================================================================
// Fraîcheur d'une annonce (Lot 2, C3) — espace propriétaire / agence uniquement.
// « À confirmer » après 14 jours sans confirmation (déclassement dans la
// recherche, aucun badge public) ; retrait automatique à 30 jours.
// =============================================================================

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, Loader2, RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-helper";
import { confirmListingAvailability, setPropertyStatus } from "@/actions/properties";

const fmt = (d: Date) => d.toLocaleDateString("fr-FR", { day: "numeric", month: "long", timeZone: "Africa/Porto-Novo" });

export function FreshnessNotice({
  propertyId,
  status,
  confirmedAt,
  awaitingConfirmation,
  expiredForFreshness,
  staleAt,
  expireAt,
}: {
  propertyId: string;
  status: string;
  confirmedAt: string | null;
  awaitingConfirmation: boolean;
  expiredForFreshness: boolean;
  /** Échéances calculées côté serveur (14 et 30 jours). */
  staleAt: string | null;
  expireAt: string | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function confirm() {
    startTransition(async () => {
      const res = await confirmListingAvailability(propertyId);
      if (!res.success) {
        toast.error(res.error ?? "Impossible d'enregistrer la confirmation.");
        return;
      }
      toast.success("Disponibilité confirmée : l'annonce retrouve sa place dans la recherche.");
      router.refresh();
    });
  }

  function reactivate() {
    startTransition(async () => {
      const res = await setPropertyStatus(propertyId, "AVAILABLE");
      if (!res.success) {
        toast.error(res.error ?? "Impossible de remettre l'annonce en ligne.");
        return;
      }
      const applied = (res.data as { status?: string } | undefined)?.status;
      toast.success(
        applied === "PENDING_REVIEW"
          ? "Annonce envoyée à la modération : elle sera en ligne après validation."
          : "Annonce remise en ligne.",
      );
      router.refresh();
    });
  }

  if (expiredForFreshness) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
        <span className="font-medium">Retirée faute de confirmation</span>
        <Button size="sm" variant="outline" className="h-7 gap-1 bg-white" disabled={pending} onClick={reactivate}>
          {pending ? <Loader2 className="size-3.5 animate-spin" /> : <RotateCcw className="size-3.5" />}
          Remettre en ligne
        </Button>
      </div>
    );
  }

  if (status !== "AVAILABLE") return null;

  const confirmed = confirmedAt ? new Date(confirmedAt) : null;
  if (awaitingConfirmation) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
        <span className="flex items-center gap-1.5">
          <AlertTriangle className="size-3.5" aria-hidden />
          <span>
            <span className="font-semibold">À confirmer</span>
            {expireAt ? ` · retrait de la recherche le ${fmt(new Date(expireAt))}` : ""}
          </span>
        </span>
        <Button size="sm" className="h-7 gap-1 bg-kaza-green text-white hover:bg-kaza-green/90" disabled={pending} onClick={confirm}>
          {pending ? <Loader2 className="size-3.5 animate-spin" /> : <CheckCircle2 className="size-3.5" />}
          Confirmer la disponibilité
        </Button>
      </div>
    );
  }

  if (!confirmed || !staleAt) return null;
  return (
    <p className="text-xs text-muted-foreground">
      Disponibilité confirmée le {fmt(confirmed)} · à reconfirmer avant le {fmt(new Date(staleAt))}
    </p>
  );
}
