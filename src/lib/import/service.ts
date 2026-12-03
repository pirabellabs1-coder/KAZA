import "server-only";

import { createHash } from "node:crypto";

import type { SupabaseClient } from "@/lib/db/types";
import { getPool } from "@/lib/db/pool";
import { CsvError, parseCsv } from "@/lib/import/csv";
import { mapRow, missingColumns, type ImportRow } from "@/lib/import/listing-rows";
import { buildPropertyRow } from "@/lib/properties/payload";

// =============================================================================
// Import CSV d'annonces — service (Lot 2, C5).
// Deux étapes : analyse (prévisualisation, rien n'est créé) puis création,
// qui RE-analyse le fichier (la prévisualisation n'est jamais crue sur parole).
// Les annonces sont toujours créées « en attente de modération », pour le
// compte de l'utilisateur connecté, avec le client de l'utilisateur (RLS et
// garde-fous de la base actifs).
// =============================================================================

export type RowStatus = "valid" | "invalid" | "duplicate";

export interface AnalyzedRow extends ImportRow {
  status: RowStatus;
}

export interface ImportAnalysis {
  ok: boolean;
  /** Erreur bloquante du fichier (format, taille, colonnes). */
  error?: string;
  sha256: string;
  rows: AnalyzedRow[];
  counts: { total: number; valid: number; invalid: number; duplicate: number };
}

export function fileSha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export async function analyzeImport(text: string, ownerId: string, db: SupabaseClient): Promise<ImportAnalysis> {
  const sha256 = fileSha256(text);
  const empty = { total: 0, valid: 0, invalid: 0, duplicate: 0 };
  let parsed;
  try {
    parsed = parseCsv(text);
  } catch (err) {
    return { ok: false, error: err instanceof CsvError ? err.message : "Fichier illisible.", sha256, rows: [], counts: empty };
  }
  const missing = missingColumns(parsed.headers);
  if (missing.length > 0) {
    return { ok: false, error: `Colonnes obligatoires absentes : ${missing.join(", ")}. Utilisez le modèle.`, sha256, rows: [], counts: empty };
  }

  const mapped = parsed.rows.map((r) => mapRow(parsed.headers, r.cells, r.line));

  // Doublons : référence déjà importée par ce compte, ou répétée dans le fichier.
  const refs = [...new Set(mapped.map((r) => r.ref).filter(Boolean))];
  const existing = new Set<string>();
  if (refs.length > 0) {
    const { data } = await db.from("properties").select("import_ref").eq("owner_id", ownerId).in("import_ref", refs);
    for (const r of (data ?? []) as { import_ref: string | null }[]) if (r.import_ref) existing.add(r.import_ref);
  }
  const seen = new Set<string>();
  const rows: AnalyzedRow[] = mapped.map((r) => {
    if (r.errors.length > 0) return { ...r, status: "invalid" };
    if (existing.has(r.ref)) return { ...r, status: "duplicate", errors: ["Déjà importée (même référence)."] };
    if (seen.has(r.ref)) return { ...r, status: "duplicate", errors: ["Référence répétée dans le fichier."] };
    seen.add(r.ref);
    return { ...r, status: "valid" };
  });
  return {
    ok: true,
    sha256,
    rows,
    counts: {
      total: rows.length,
      valid: rows.filter((r) => r.status === "valid").length,
      invalid: rows.filter((r) => r.status === "invalid").length,
      duplicate: rows.filter((r) => r.status === "duplicate").length,
    },
  };
}

export interface ImportOutcome {
  created: number;
  duplicates: number;
  failed: { line: number; ref: string; error: string }[];
  propertyIds: string[];
}

/** Crée les lignes valides, une à une, toujours en attente de modération. */
export async function createImportedListings(rows: AnalyzedRow[], ownerId: string, db: SupabaseClient): Promise<ImportOutcome> {
  const out: ImportOutcome = { created: 0, duplicates: 0, failed: [], propertyIds: [] };
  for (const row of rows) {
    if (row.status !== "valid" || !row.data) continue;
    const { data, error } = await db
      .from("properties")
      .insert(buildPropertyRow(ownerId, row.data, "PENDING_REVIEW", { importRef: row.ref }))
      .select("id")
      .single();
    if (error) {
      if (error.code === "23505") out.duplicates++;
      else {
        console.error("[import] insert", error.code ?? "?");
        out.failed.push({ line: row.line, ref: row.ref, error: "Création refusée par la base." });
      }
      continue;
    }
    out.created++;
    out.propertyIds.push((data as { id: string }).id);
  }
  return out;
}

/** Trace d'un import (écriture serveur ; l'utilisateur lit ses propres imports). */
export async function recordImport(input: {
  userId: string;
  fileName: string;
  sha256: string;
  status: "PREVIEWED" | "COMPLETED" | "FAILED";
  counts: ImportAnalysis["counts"];
  created?: number;
  errors?: { line: number; ref: string; errors: string[] }[];
}): Promise<void> {
  try {
    await getPool().query(
      `INSERT INTO public.listing_imports
         (user_id, file_name, file_sha256, status, total_rows, valid_rows, invalid_rows, duplicate_rows, created_rows, errors, completed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, CASE WHEN $4 = 'PREVIEWED' THEN NULL ELSE NOW() END)`,
      [
        input.userId,
        input.fileName.slice(0, 200),
        input.sha256,
        input.status,
        input.counts.total,
        input.counts.valid,
        input.counts.invalid,
        input.counts.duplicate,
        input.created ?? 0,
        JSON.stringify((input.errors ?? []).slice(0, 500)),
      ],
    );
  } catch (err) {
    console.error("[import] trace", err instanceof Error ? err.message : err);
  }
}

/** Une ligne RUNNING plus vieille que ce délai est un import interrompu (crash). */
const STALE_RUNNING_MINUTES = 15;

/**
 * Réserve l'import AVANT toute création : une ligne RUNNING par compte au plus
 * (index unique partiel). Renvoie l'id réservé, ou null si un import du même
 * compte est déjà en cours. Une réservation abandonnée (> 15 min) est libérée.
 */
export async function reserveImport(input: {
  userId: string;
  fileName: string;
  sha256: string;
  counts: ImportAnalysis["counts"];
}): Promise<string | null> {
  const pool = getPool();
  await pool.query(
    `UPDATE public.listing_imports
        SET status = 'FAILED', completed_at = NOW(),
            errors = '[{"line":0,"ref":"","errors":["Import interrompu."]}]'::jsonb
      WHERE user_id = $1 AND status = 'RUNNING'
        AND created_at < NOW() - make_interval(mins => $2)`,
    [input.userId, STALE_RUNNING_MINUTES],
  );
  try {
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO public.listing_imports
         (user_id, file_name, file_sha256, status, total_rows, valid_rows, invalid_rows, duplicate_rows)
       VALUES ($1, $2, $3, 'RUNNING', $4, $5, $6, $7)
       RETURNING id`,
      [
        input.userId,
        input.fileName.slice(0, 200),
        input.sha256,
        input.counts.total,
        input.counts.valid,
        input.counts.invalid,
        input.counts.duplicate,
      ],
    );
    return rows[0]?.id ?? null;
  } catch (err) {
    if ((err as { code?: string }).code === "23505") return null;
    throw err;
  }
}

/** Clôt une réservation (toujours appelé, y compris après une erreur). */
export async function finishImport(
  id: string,
  input: { status: "COMPLETED" | "FAILED"; created: number; errors: { line: number; ref: string; errors: string[] }[] },
): Promise<void> {
  try {
    await getPool().query(
      `UPDATE public.listing_imports
          SET status = $2, created_rows = $3, errors = $4::jsonb, completed_at = NOW()
        WHERE id = $1 AND status = 'RUNNING'`,
      [id, input.status, input.created, JSON.stringify(input.errors.slice(0, 500))],
    );
  } catch (err) {
    console.error("[import] clôture", err instanceof Error ? err.message : err);
  }
}

/**
 * Imports confirmés dans la dernière heure, en cours compris
 * (limite : 5 par heure et par compte).
 */
export async function importsLastHour(userId: string): Promise<number> {
  const { rows } = await getPool().query<{ n: string }>(
    `SELECT count(*) AS n FROM public.listing_imports
      WHERE user_id = $1 AND status IN ('RUNNING', 'COMPLETED') AND created_at > NOW() - INTERVAL '1 hour'`,
    [userId],
  );
  return Number(rows[0]?.n ?? 0);
}

/** Analyses (prévisualisations) dans la dernière heure : limite large anti-abus. */
export async function previewsLastHour(userId: string): Promise<number> {
  const { rows } = await getPool().query<{ n: string }>(
    `SELECT count(*) AS n FROM public.listing_imports
      WHERE user_id = $1 AND status = 'PREVIEWED' AND created_at > NOW() - INTERVAL '1 hour'`,
    [userId],
  );
  return Number(rows[0]?.n ?? 0);
}

/** Ce fichier exact a-t-il été prévisualisé par ce compte dans l'heure ? */
export async function hasRecentPreview(userId: string, sha256: string): Promise<boolean> {
  const { rows } = await getPool().query(
    `SELECT 1 FROM public.listing_imports
      WHERE user_id = $1 AND file_sha256 = $2 AND status = 'PREVIEWED'
        AND created_at > NOW() - INTERVAL '1 hour'
      LIMIT 1`,
    [userId, sha256],
  );
  return rows.length > 0;
}
