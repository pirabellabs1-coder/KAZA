"use server";

// =============================================================================
// Import CSV d'annonces — actions serveur (Lot 2, C5).
// Réservé aux comptes propriétaire et agence (rôle lu en base). Deux étapes :
//   1. previewListingImport : analyse et prévisualisation, rien n'est créé ;
//   2. confirmListingImport : le fichier est RE-analysé, puis les lignes
//      valides sont créées en attente de modération pour le compte connecté.
// Limites : 1 Mo, 500 lignes, 30 analyses et 5 imports par heure (compteurs en
// base), un seul import en cours par compte (réservation en base), quota
// d'annonces de l'abonnement vérifié APRÈS la réservation, et refus si le quota
// ne peut pas être lu.
// =============================================================================

import { revalidatePath } from "next/cache";

import type { SupabaseClient } from "@/lib/db/types";
import { createClient } from "@/lib/db/server";
import { MAX_IMPORT_BYTES } from "@/lib/import/csv";
import {
  analyzeImport,
  createImportedListings,
  finishImport,
  hasRecentPreview,
  importsLastHour,
  previewsLastHour,
  recordImport,
  reserveImport,
  type AnalyzedRow,
} from "@/lib/import/service";
import { getActiveSubscription } from "@/lib/queries/subscriptions";
import { getPlanQuotas } from "@/lib/subscriptions/quotas";

const MAX_IMPORTS_PER_HOUR = 5;
const MAX_PREVIEWS_PER_HOUR = 30;
const ALLOWED_ROLES = new Set(["OWNER", "AGENCY"]);

export interface PreviewRow {
  line: number;
  ref: string;
  title: string;
  status: AnalyzedRow["status"];
  errors: string[];
  city: string | null;
  price: number | null;
}

export type ImportPreviewResult =
  | { ok: true; sha256: string; counts: { total: number; valid: number; invalid: number; duplicate: number }; rows: PreviewRow[] }
  | { ok: false; error: string };

export type ImportConfirmResult =
  | {
      ok: true;
      created: number;
      duplicates: number;
      invalid: number;
      failed: { line: number; ref: string; error: string }[];
      rows: PreviewRow[];
    }
  | { ok: false; error: string };

async function currentImporter(): Promise<{ ok: true; userId: string; db: SupabaseClient } | { ok: false; error: string }> {
  const db = (await createClient()) as unknown as SupabaseClient;
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return { ok: false, error: "Connectez-vous pour importer des annonces." };
  const { data } = await db.from("users").select("role").eq("id", user.id).maybeSingle();
  const role = (data as { role?: string } | null)?.role ?? "";
  if (!ALLOWED_ROLES.has(role)) return { ok: false, error: "L'import est réservé aux comptes propriétaire et agence." };
  return { ok: true, userId: user.id, db };
}

async function readFile(form: FormData): Promise<{ ok: true; name: string; text: string } | { ok: false; error: string }> {
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Choisissez un fichier CSV." };
  if (file.size > MAX_IMPORT_BYTES) return { ok: false, error: "Fichier trop volumineux (1 Mo maximum)." };
  if (!/\.csv$/i.test(file.name)) return { ok: false, error: "Le fichier doit être au format .csv." };
  const text = await file.text();
  if (text.includes("\u0000")) return { ok: false, error: "Ce fichier n'est pas un texte CSV." };
  // Export Excel « CSV (séparateur point-virgule) » = Windows-1252 : les accents
  // deviendraient « � » sans aucune erreur. On demande l'export UTF-8.
  if (text.includes("�")) {
    return { ok: false, error: "Encodage non reconnu : enregistrez le fichier au format « CSV UTF-8 » puis réessayez." };
  }
  return { ok: true, name: file.name, text };
}

function toPreview(rows: AnalyzedRow[]): PreviewRow[] {
  return rows.map((r) => ({
    line: r.line,
    ref: r.ref,
    title: r.title,
    status: r.status,
    errors: r.errors,
    city: r.data?.city ?? null,
    price: r.data?.price ?? null,
  }));
}

export async function previewListingImport(form: FormData): Promise<ImportPreviewResult> {
  const who = await currentImporter();
  if (!who.ok) return who;
  const file = await readFile(form);
  if (!file.ok) return file;
  if ((await previewsLastHour(who.userId)) >= MAX_PREVIEWS_PER_HOUR) {
    return { ok: false, error: `Limite atteinte : ${MAX_PREVIEWS_PER_HOUR} analyses par heure. Réessayez plus tard.` };
  }

  const analysis = await analyzeImport(file.text, who.userId, who.db);
  if (!analysis.ok) return { ok: false, error: analysis.error ?? "Fichier illisible." };
  await recordImport({ userId: who.userId, fileName: file.name, sha256: analysis.sha256, status: "PREVIEWED", counts: analysis.counts });
  return { ok: true, sha256: analysis.sha256, counts: analysis.counts, rows: toPreview(analysis.rows) };
}

export async function confirmListingImport(form: FormData): Promise<ImportConfirmResult> {
  const who = await currentImporter();
  if (!who.ok) return who;
  const file = await readFile(form);
  if (!file.ok) return file;

  // Le fichier est relu et revalidé : la prévisualisation n'est jamais crue sur
  // parole, mais elle est obligatoire et doit porter sur ce fichier exact.
  const analysis = await analyzeImport(file.text, who.userId, who.db);
  if (!analysis.ok) return { ok: false, error: analysis.error ?? "Fichier illisible." };
  const expected = form.get("sha256");
  if (typeof expected !== "string" || expected !== analysis.sha256 || !(await hasRecentPreview(who.userId, analysis.sha256))) {
    return { ok: false, error: "Le fichier a changé depuis la prévisualisation, ou n'a pas été analysé : relancez l'analyse." };
  }
  if (analysis.counts.valid === 0) return { ok: false, error: "Aucune ligne valide à importer." };

  if ((await importsLastHour(who.userId)) >= MAX_IMPORTS_PER_HOUR) {
    return { ok: false, error: `Limite atteinte : ${MAX_IMPORTS_PER_HOUR} imports par heure. Réessayez plus tard.` };
  }
  const importId = await reserveImport({ userId: who.userId, fileName: file.name, sha256: analysis.sha256, counts: analysis.counts });
  if (!importId) return { ok: false, error: "Un import est déjà en cours pour ce compte : attendez sa fin." };

  let created = 0;
  let errors: { line: number; ref: string; errors: string[] }[] = [];
  try {
    // Quota d'annonces de l'abonnement, compté APRÈS la réservation (aucun autre
    // import du compte ne peut tourner en même temps). Lecture impossible = refus.
    let quotaError: string | null = null;
    try {
      const sub = await getActiveSubscription(who.userId);
      const quotas = getPlanQuotas(sub?.plan ?? null);
      if (Number.isFinite(quotas.maxListings)) {
        const { count, error } = await who.db
          .from("properties")
          .select("id", { count: "exact", head: true })
          .eq("owner_id", who.userId)
          .neq("status", "ARCHIVED");
        if (error || count === null || count === undefined) {
          quotaError = "Impossible de vérifier votre quota d'annonces pour le moment. Réessayez plus tard.";
        } else if (count + analysis.counts.valid > quotas.maxListings) {
          quotaError = `Quota d'annonces dépassé : ${count} annonce(s) + ${analysis.counts.valid} à importer pour ${quotas.maxListings} autorisée(s) (plan ${quotas.label}).`;
        }
      }
    } catch {
      quotaError = "Impossible de vérifier votre quota d'annonces pour le moment. Réessayez plus tard.";
    }
    if (quotaError) {
      errors = [{ line: 0, ref: "", errors: [quotaError] }];
      return { ok: false, error: quotaError };
    }

    const outcome = await createImportedListings(analysis.rows, who.userId, who.db);
    created = outcome.created;
    errors = analysis.rows
      .filter((r) => r.status !== "valid")
      .map((r) => ({ line: r.line, ref: r.ref, errors: r.errors }))
      .concat(outcome.failed.map((f) => ({ line: f.line, ref: f.ref, errors: [f.error] })));

    revalidatePath("/owner/properties");
    revalidatePath("/agency/portfolio");
    return {
      ok: true,
      created: outcome.created,
      duplicates: analysis.counts.duplicate + outcome.duplicates,
      invalid: analysis.counts.invalid,
      failed: outcome.failed,
      rows: toPreview(analysis.rows),
    };
  } finally {
    await finishImport(importId, { status: created > 0 ? "COMPLETED" : "FAILED", created, errors });
  }
}
