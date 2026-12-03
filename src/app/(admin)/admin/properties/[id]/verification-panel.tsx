"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Info,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";

import {
  requestListingVerification,
  type VerificationReport,
} from "@/actions/listing-verification";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const VERDICT = {
  OK: { label: "Aucun signal", className: "border-emerald-200 bg-emerald-100 text-emerald-800", Icon: ShieldCheck },
  A_VERIFIER: { label: "À vérifier", className: "border-amber-200 bg-amber-100 text-amber-800", Icon: AlertTriangle },
  SUSPECT: { label: "Suspect", className: "border-rose-200 bg-rose-100 text-rose-800", Icon: ShieldAlert },
} as const;

const LEVEL = {
  info: { Icon: Info, className: "text-slate-500" },
  warning: { Icon: AlertTriangle, className: "text-amber-600" },
  danger: { Icon: ShieldAlert, className: "text-rose-600" },
} as const;

const AI_STATUS: Record<string, string> = {
  DISABLED: "Analyse IA non activée (accès Bedrock à configurer) : seuls les contrôles automatiques ont tourné.",
  ERROR: "L'analyse IA a échoué ; les contrôles automatiques restent valables.",
  REFUSED: "Le modèle IA a refusé d'analyser ces médias.",
};

export function VerificationPanel({
  propertyId,
  report,
}: {
  propertyId: string;
  report: VerificationReport | null;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const running = report?.status === "RUNNING" || report?.status === "PENDING";

  function launch() {
    setMessage(null);
    startTransition(async () => {
      const res = await requestListingVerification(propertyId);
      setMessage(
        res.success
          ? "Analyse lancée : elle prend généralement 1 à 2 minutes. Actualisez la page ensuite."
          : (res.error ?? "Impossible de lancer l'analyse."),
      );
      router.refresh();
    });
  }

  const verdict = report?.verdict ? VERDICT[report.verdict] : null;

  return (
    <section className="rounded-xl border bg-white p-4 sm:p-5" aria-labelledby="verif-title">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 id="verif-title" className="flex items-center gap-2 font-heading text-lg font-semibold text-kaza-navy">
          <ShieldCheck className="size-5" />
          Vérification anti-fraude des médias
        </h2>
        <Button size="sm" variant="outline" onClick={launch} disabled={isPending || running}>
          {isPending || running ? (
            <Loader2 className="mr-1.5 size-4 animate-spin" />
          ) : (
            <RefreshCw className="mr-1.5 size-4" />
          )}
          {report ? "Relancer l'analyse" : "Lancer l'analyse"}
        </Button>
      </div>

      {message && <p className="mb-3 text-sm text-muted-foreground">{message}</p>}

      {!report && (
        <p className="text-sm text-muted-foreground">
          Aucune analyse pour cette annonce. Lancez-la pour comparer photos, vidéo et position déclarée.
        </p>
      )}

      {report && running && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> Analyse en cours…
        </p>
      )}

      {report?.status === "ERROR" && (
        <p className="text-sm text-rose-700">L&apos;analyse a échoué : {report.error ?? "erreur inconnue"}</p>
      )}

      {report?.status === "DONE" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            {verdict && (
              <Badge className={cn("gap-1", verdict.className)}>
                <verdict.Icon className="size-3.5" />
                {verdict.label}
              </Badge>
            )}
            <span className="text-sm text-muted-foreground">
              Score de risque : <strong className="text-foreground">{report.riskScore ?? 0}/100</strong>
            </span>
            {report.completedAt && (
              <span className="text-xs text-muted-foreground">
                {new Date(report.completedAt).toLocaleString("fr-FR")}
              </span>
            )}
          </div>

          {report.aiSummary && (
            <div className="rounded-lg border border-kaza-blue/20 bg-kaza-blue/5 p-3 text-sm">
              <p className="mb-1 flex items-center gap-1.5 font-medium text-kaza-navy">
                <Bot className="size-4" /> Synthèse de l&apos;analyse IA
              </p>
              <p className="text-foreground">{report.aiSummary}</p>
            </div>
          )}
          {report.aiStatus && AI_STATUS[report.aiStatus] && (
            <p className="text-xs text-muted-foreground">{AI_STATUS[report.aiStatus]}</p>
          )}

          {report.findings.length === 0 ? (
            <p className="flex items-center gap-2 text-sm text-emerald-700">
              <CheckCircle2 className="size-4" /> Aucune anomalie relevée.
            </p>
          ) : (
            <ul className="space-y-2">
              {report.findings.map((f, i) => {
                const lvl = LEVEL[f.level];
                return (
                  <li key={i} className="flex gap-2.5 rounded-lg border p-3 text-sm">
                    <lvl.Icon className={cn("mt-0.5 size-4 shrink-0", lvl.className)} aria-hidden />
                    <div className="min-w-0">
                      <p className="font-medium text-foreground">
                        {f.title}{" "}
                        <span className="ml-1 text-xs font-normal text-muted-foreground">
                          {f.source === "ia" ? "· IA" : "· contrôle automatique"}
                        </span>
                      </p>
                      <p className="break-words text-muted-foreground">{f.detail}</p>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="text-xs text-muted-foreground">
            Ces signaux aident à la décision : la validation ou le refus de l&apos;annonce reste à
            l&apos;administrateur.
          </p>
        </div>
      )}
    </section>
  );
}
