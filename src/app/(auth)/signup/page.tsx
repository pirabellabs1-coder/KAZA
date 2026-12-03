import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { isGoogleAuthEnabled } from "@/lib/auth/google-oauth";

import { SignupForm } from "./signup-form";

// Rendu à la demande : l'activation de Google est lue à l'exécution
// (variables SSM), pas au build.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Inscription",
};

export default function SignupPage() {
  return (
    <div className="space-y-6">
      <Suspense fallback={null}>
        <SignupForm googleEnabled={isGoogleAuthEnabled()} />
      </Suspense>

      <p className="text-center text-sm text-muted-foreground">
        Déjà un compte ?{" "}
        <Link
          href="/login"
          className="font-semibold text-kaza-blue transition-colors hover:underline"
        >
          Se connecter
        </Link>
      </p>
    </div>
  );
}
