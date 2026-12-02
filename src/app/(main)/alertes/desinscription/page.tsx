import type { Metadata } from "next";
import Link from "next/link";
import { BellOff } from "lucide-react";

import { verifyUnsubscribeToken } from "@/lib/alerts/unsubscribe";

import { UnsubscribeForm } from "./unsubscribe-form";

// =============================================================================
// Désinscription des alertes de recherche (Lot 2, C2).
// Le lien de l'e-mail mène ici : la désinscription demande un clic de
// confirmation, pour qu'un antivirus de messagerie qui ouvre les liens ne
// désinscrive pas l'utilisateur à sa place.
// =============================================================================

export const metadata: Metadata = {
  title: "Alertes de recherche — désinscription",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

export default async function UnsubscribePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const u = typeof sp.u === "string" ? sp.u : "";
  const t = typeof sp.t === "string" ? sp.t : "";
  const valid = verifyUnsubscribeToken(u, t);

  return (
    <div className="mx-auto flex min-h-[60vh] max-w-lg flex-col items-center justify-center px-4 py-16">
      <div className="w-full rounded-3xl border border-gray-200 bg-white p-8 text-center shadow-sm">
        <div className="mx-auto mb-4 flex size-12 items-center justify-center rounded-full bg-kaza-blue/10 text-kaza-blue">
          <BellOff className="size-6" aria-hidden />
        </div>
        <h1 className="font-heading text-2xl font-bold text-kaza-navy">Alertes de recherche</h1>
        {valid ? (
          <>
            <p className="mb-6 mt-2 text-sm text-muted-foreground">
              Vous ne recevrez plus le récapitulatif quotidien des nouvelles annonces par e-mail. Vos
              recherches enregistrées et vos notifications sur le site sont conservées.
            </p>
            <UnsubscribeForm u={u} t={t} />
          </>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">
            Ce lien n&apos;est pas valide ou a expiré. Vous pouvez gérer vos alertes depuis vos{" "}
            <Link href="/settings/notifications" className="font-medium text-kaza-blue underline">
              préférences de notification
            </Link>
            .
          </p>
        )}
      </div>
    </div>
  );
}
