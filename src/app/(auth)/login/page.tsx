import type { Metadata } from "next";
import Link from "next/link";

import { AuthErrorBanner, GoogleButton } from "@/components/auth/google-button";
import { FadeIn } from "@/components/shared/fade-in";

import { LoginForm } from "./login-form";

export const metadata: Metadata = {
  title: "Connexion",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ erreur?: string }>;
}) {
  const { erreur } = await searchParams;
  return (
    <div className="space-y-8">
      <FadeIn delay={0}>
        <div className="space-y-3">
          <h1 className="font-heading text-3xl font-bold tracking-tight text-kaza-navy sm:text-4xl">
            Bon retour parmi nous
          </h1>
          <p className="text-sm text-muted-foreground">
            Connectez-vous pour accéder à votre tableau de bord, vos visites,
            vos paiements et bien plus.
          </p>
        </div>
      </FadeIn>

      <FadeIn delay={100}>
        <div className="space-y-4">
          <AuthErrorBanner code={erreur} />
          <GoogleButton />
        </div>
        <LoginForm />
      </FadeIn>

      <FadeIn delay={300}>
        <p className="text-center text-sm text-muted-foreground">
          Pas encore de compte ?{" "}
          <Link
            href="/signup"
            className="font-semibold text-kaza-blue transition-colors hover:underline"
          >
            Créer un compte gratuit
          </Link>
        </p>
      </FadeIn>
    </div>
  );
}
