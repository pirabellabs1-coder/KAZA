import type { Metadata } from "next";

import { SettingsHeader } from "../settings-form";
import { SecurityClient } from "./security-client";

export const metadata: Metadata = {
  title: "Sécurité — Paramètres",
};

export default async function SecurityPage({
  searchParams,
}: {
  searchParams: Promise<{ admin2fa?: string }>;
}) {
  const { admin2fa } = await searchParams;
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <SettingsHeader
        title="Sécurité"
        description="Protégez votre compte avec un mot de passe fort, la double authentification et le suivi des sessions."
      />
      {admin2fa === "1" && (
        <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          L&apos;accès à l&apos;administration exige la double authentification. Activez-la ci-dessous
          avec une application d&apos;authentification, puis reconnectez-vous par le portail administrateur.
        </div>
      )}
      <SecurityClient />
    </div>
  );
}
