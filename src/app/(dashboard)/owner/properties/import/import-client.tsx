"use client";

// =============================================================================
// Import CSV d'annonces — interface (Lot 2, C5).
// 1. choisir le fichier → 2. prévisualisation (valides, invalides, doublons)
// → 3. confirmation explicite → rapport téléchargeable (cellules neutralisées).
// =============================================================================

import { useRef, useState, useTransition } from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, Download, FileUp, Loader2, XCircle } from "lucide-react";

import {
  confirmListingImport,
  previewListingImport,
  type ImportConfirmResult,
  type PreviewRow,
} from "@/actions/listing-import";
import { Button } from "@/components/ui/button";
import { toCsv } from "@/lib/import/csv";

const STATUS_LABEL: Record<PreviewRow["status"], string> = {
  valid: "Valide",
  invalid: "Invalide",
  duplicate: "Doublon",
};

function downloadReport(rows: PreviewRow[]) {
  const csv = toCsv([
    ["ligne", "reference_externe", "titre", "etat", "motifs"],
    ...rows.map((r) => [String(r.line), r.ref, r.title, STATUS_LABEL[r.status], r.errors.join(" | ")]),
  ]);
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "rapport-import-kaabo.csv";
  a.click();
  URL.revokeObjectURL(url);
}

export function ImportClient() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<{ sha256: string; counts: Record<string, number>; rows: PreviewRow[] } | null>(null);
  const [result, setResult] = useState<Extract<ImportConfirmResult, { ok: true }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function analyze() {
    if (!file) return;
    setError(null);
    setResult(null);
    startTransition(async () => {
      const form = new FormData();
      form.append("file", file);
      const res = await previewListingImport(form);
      if (!res.ok) {
        setPreview(null);
        setError(res.error);
        return;
      }
      setPreview({ sha256: res.sha256, counts: res.counts, rows: res.rows });
    });
  }

  function confirm() {
    if (!file || !preview) return;
    setError(null);
    startTransition(async () => {
      const form = new FormData();
      form.append("file", file);
      form.append("sha256", preview.sha256);
      const res = await confirmListingImport(form);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setResult(res);
      setPreview(null);
    });
  }

  function reset() {
    setFile(null);
    setPreview(null);
    setResult(null);
    setError(null);
    if (inputRef.current) inputRef.current.value = "";
  }

  return (
    <div className="space-y-6">
      {/* Étape 1 : fichier */}
      <div className="rounded-2xl border bg-white p-5">
        <label htmlFor="import-file" className="mb-2 block text-sm font-semibold text-kaza-navy">
          1. Fichier CSV (modèle Kaabo, 1 Mo et 500 lignes maximum)
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <input
            id="import-file"
            ref={inputRef}
            type="file"
            accept=".csv,text/csv"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setPreview(null);
              setResult(null);
              setError(null);
            }}
            className="block w-full max-w-sm text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-kaza-navy file:px-3 file:py-2 file:text-white"
          />
          <Button onClick={analyze} disabled={!file || pending} className="gap-2 bg-kaza-navy text-white hover:bg-kaza-navy/90">
            {pending && !preview ? <Loader2 className="size-4 animate-spin" /> : <FileUp className="size-4" />}
            Analyser le fichier
          </Button>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          L&apos;analyse ne crée rien. Les photos s&apos;ajoutent ensuite depuis chaque annonce.
        </p>
      </div>

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <XCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
          {error}
        </div>
      )}

      {/* Étape 2 : prévisualisation */}
      {preview && (
        <div className="space-y-4 rounded-2xl border bg-white p-5">
          <p className="text-sm font-semibold text-kaza-navy">2. Prévisualisation</p>
          <div className="flex flex-wrap gap-2 text-xs">
            <span className="rounded-full bg-emerald-50 px-3 py-1 font-medium text-emerald-700">{preview.counts.valid} valide(s)</span>
            <span className="rounded-full bg-red-50 px-3 py-1 font-medium text-red-700">{preview.counts.invalid} invalide(s)</span>
            <span className="rounded-full bg-amber-50 px-3 py-1 font-medium text-amber-800">{preview.counts.duplicate} doublon(s)</span>
          </div>
          <PreviewTable rows={preview.rows} />
          <div className="flex flex-wrap items-center gap-3 border-t pt-4">
            <Button
              onClick={confirm}
              disabled={pending || preview.counts.valid === 0}
              className="gap-2 bg-kaza-green text-white hover:bg-kaza-green/90"
            >
              {pending ? <Loader2 className="size-4 animate-spin" /> : <CheckCircle2 className="size-4" />}
              Créer {preview.counts.valid} annonce(s) en attente de modération
            </Button>
            <Button variant="outline" onClick={() => downloadReport(preview.rows)} className="gap-2">
              <Download className="size-4" />
              Rapport d&apos;analyse
            </Button>
            <Button variant="ghost" onClick={reset} disabled={pending}>
              Annuler
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Les lignes invalides et les doublons sont ignorés. Les annonces créées passent par la modération avant toute publication.
          </p>
        </div>
      )}

      {/* Étape 3 : rapport */}
      {result && (
        <div className="space-y-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-sm text-emerald-900">
          <p className="flex items-center gap-2 font-semibold">
            <CheckCircle2 className="size-4" aria-hidden />
            Import terminé : {result.created} annonce(s) créée(s), en attente de modération.
          </p>
          <p>
            {result.duplicates} doublon(s) et {result.invalid} ligne(s) invalide(s) ignorés
            {result.failed.length > 0 ? `, ${result.failed.length} échec(s) de création` : ""}.
          </p>
          <div className="flex flex-wrap gap-3">
            <Button variant="outline" onClick={() => downloadReport(result.rows)} className="gap-2 bg-white">
              <Download className="size-4" />
              Télécharger le rapport
            </Button>
            <Button asChild className="bg-kaza-navy text-white hover:bg-kaza-navy/90">
              <Link href="/owner/properties">Voir mes annonces et ajouter les photos</Link>
            </Button>
            <Button variant="ghost" onClick={reset}>
              Nouvel import
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function PreviewTable({ rows }: { rows: PreviewRow[] }) {
  return (
    <div className="max-h-[28rem] overflow-auto rounded-lg border">
      <table className="w-full min-w-[640px] text-left text-sm">
        <thead className="sticky top-0 bg-gray-50 text-xs uppercase text-muted-foreground">
          <tr>
            <th className="px-3 py-2">Ligne</th>
            <th className="px-3 py-2">Référence</th>
            <th className="px-3 py-2">Titre</th>
            <th className="px-3 py-2">État</th>
            <th className="px-3 py-2">Motifs</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.line}-${r.ref}`} className="border-t align-top">
              <td className="px-3 py-2 tabular-nums">{r.line}</td>
              <td className="px-3 py-2 font-mono text-xs">{r.ref || "—"}</td>
              <td className="px-3 py-2">{r.title || "—"}</td>
              <td className="px-3 py-2">
                {r.status === "valid" ? (
                  <span className="text-emerald-700">Valide</span>
                ) : r.status === "duplicate" ? (
                  <span className="inline-flex items-center gap-1 text-amber-700">
                    <AlertTriangle className="size-3" aria-hidden />
                    Doublon
                  </span>
                ) : (
                  <span className="text-red-700">Invalide</span>
                )}
              </td>
              <td className="px-3 py-2 text-xs text-muted-foreground">{r.errors.join(" · ") || "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
