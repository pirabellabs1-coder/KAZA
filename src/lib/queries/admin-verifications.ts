import "server-only";

import { getPool } from "@/lib/db/pool";
import { RULES_VERSION } from "@/lib/verification/signals";

// =============================================================================
// État anti-fraude des annonces pour la modération (Lot 2, C4).
// Lecture serveur : à n'appeler que depuis l'espace d'administration ou une
// action réservée aux administrateurs. Jamais exposé au propriétaire ni au public.
//
// Règle UNIQUE de confirmation (approveProperty, réaffichage, interface) :
// le modérateur doit confirmer explicitement quand l'analyse est
//   - absente, en cours ou en échec ;
//   - faite avec d'anciennes règles (ou contrôles complémentaires en échec :
//     rules_version vide) ;
//   - périmée : antérieure à la dernière modification de l'annonce, de ses
//     photos ou de sa vidéo ;
//   - ou si le verdict est « suspecte ».
// =============================================================================

export interface VerificationSummary {
  status: "PENDING" | "RUNNING" | "DONE" | "ERROR";
  verdict: "OK" | "A_VERIFIER" | "SUSPECT" | null;
  riskScore: number | null;
  rulesVersion: string | null;
  completedAt: string | null;
  /** Analyse antérieure à la dernière modification (texte, photos, vidéo). */
  stale: boolean;
  /** Motifs à examiner (niveaux « warning » et « danger »). */
  findings: { level: "warning" | "danger"; title: string; detail: string }[];
}

export async function getLatestVerifications(propertyIds: string[]): Promise<Map<string, VerificationSummary>> {
  const out = new Map<string, VerificationSummary>();
  if (propertyIds.length === 0) return out;
  const { rows } = await getPool().query<{
    property_id: string;
    status: VerificationSummary["status"];
    verdict: VerificationSummary["verdict"];
    risk_score: number | null;
    rules_version: string | null;
    completed_at: Date | null;
    stale: boolean;
    findings: { level: string; title: string; detail: string }[] | null;
  }>(
    `SELECT p.id AS property_id, v.status, v.verdict, v.risk_score, v.rules_version, v.completed_at, v.findings,
            v.created_at < GREATEST(
              p.updated_at,
              COALESCE((SELECT max(ph.uploaded_at) FROM public.property_photos ph WHERE ph.property_id = p.id), p.updated_at),
              COALESCE((SELECT max(pv.created_at) FROM public.property_videos pv WHERE pv.property_id = p.id), p.updated_at)
            ) AS stale
       FROM public.properties p
       JOIN LATERAL (
         SELECT * FROM public.listing_verifications lv
          WHERE lv.property_id = p.id ORDER BY lv.created_at DESC LIMIT 1
       ) v ON TRUE
      WHERE p.id = ANY($1::uuid[])`,
    [propertyIds],
  );
  for (const r of rows) {
    out.set(r.property_id, {
      status: r.status,
      verdict: r.verdict,
      riskScore: r.risk_score,
      rulesVersion: r.rules_version,
      completedAt: r.completed_at ? r.completed_at.toISOString() : null,
      stale: Boolean(r.stale),
      findings: (r.findings ?? [])
        .filter((f) => f.level === "warning" || f.level === "danger")
        .map((f) => ({ level: f.level as "warning" | "danger", title: String(f.title), detail: String(f.detail) })),
    });
  }
  return out;
}

/** La validation exige-t-elle une confirmation explicite du modérateur ? */
export function requiresModeratorConfirmation(v: VerificationSummary | undefined | null): boolean {
  return !v || v.status !== "DONE" || v.rulesVersion !== RULES_VERSION || v.stale || v.verdict === "SUSPECT";
}

/** Motif affiché et journalisé quand la confirmation est exigée. */
export function confirmationReason(v: VerificationSummary | undefined | null): string {
  if (v?.status === "DONE" && v.verdict === "SUSPECT" && !v.stale) return "Annonce signalée suspecte";
  if (v?.status === "DONE" && v.stale) return "Annonce modifiée depuis la dernière analyse";
  return "Analyse anti-fraude indisponible ou incomplète";
}
