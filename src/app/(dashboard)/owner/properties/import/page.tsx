import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft, Download } from "lucide-react";

import { Button } from "@/components/ui/button";
import { getCurrentDisplayUser } from "@/lib/auth/current-user";
import { IMPORT_COLUMNS } from "@/lib/import/listing-rows";

import { ImportClient } from "./import-client";

// =============================================================================
// Import CSV d'annonces (Lot 2, C5) — propriétaires et agences.
// =============================================================================

export const metadata: Metadata = {
  title: "Importer des annonces",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

export default async function ImportListingsPage() {
  const user = await getCurrentDisplayUser();
  if (!user) redirect("/login?redirect=/owner/properties/import");
  // Même règle que les actions serveur (revérifiée à chaque appel).
  if (user.role !== "OWNER" && user.role !== "AGENCY") notFound();

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link href="/owner/properties" className="mb-2 inline-flex items-center gap-1 text-sm text-kaza-blue hover:underline">
            <ArrowLeft className="size-4" aria-hidden />
            Mes annonces
          </Link>
          <h1 className="font-heading text-3xl font-bold text-kaza-navy">Importer des annonces</h1>
          <p className="mt-1 text-muted-foreground">
            Ajoutez plusieurs annonces d&apos;un coup à partir d&apos;un fichier CSV. Elles sont créées en attente de modération,
            sans photos : vous les ajoutez ensuite depuis chaque annonce.
          </p>
        </div>
        <Button asChild variant="outline" className="gap-2">
          <a href="/modeles/kaabo-import-annonces.csv" download>
            <Download className="size-4" aria-hidden />
            Télécharger le modèle
          </a>
        </Button>
      </div>

      <ImportClient />

      <details className="rounded-2xl border bg-white p-5">
        <summary className="cursor-pointer text-sm font-semibold text-kaza-navy">Colonnes du fichier</summary>
        <p className="mt-3 text-xs text-muted-foreground">
          Séparateur « ; » ou « , », encodage UTF-8. Réimporter un fichier ne recrée pas une annonce déjà importée (même
          reference_externe).
        </p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="text-xs uppercase text-muted-foreground">
              <tr>
                <th className="py-2 pr-3">Colonne</th>
                <th className="py-2 pr-3">Obligatoire</th>
                <th className="py-2 pr-3">Format</th>
                <th className="py-2">Exemple</th>
              </tr>
            </thead>
            <tbody>
              {IMPORT_COLUMNS.map((c) => (
                <tr key={c.name} className="border-t align-top">
                  <td className="py-2 pr-3 font-mono text-xs">{c.name}</td>
                  <td className="py-2 pr-3">{c.required ? "Oui" : "Non"}</td>
                  <td className="py-2 pr-3 text-muted-foreground">{c.format}</td>
                  <td className="py-2 font-mono text-xs">{c.example}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
