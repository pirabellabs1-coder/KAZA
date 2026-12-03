import { isGoogleAuthEnabled } from "@/lib/auth/google-oauth";

import { GoogleLink } from "./google-link";

/**
 * « Continuer avec Google » (composant serveur). Masqué tant que le
 * fournisseur Google n'est pas configuré (GOOGLE_AUTH_ENABLED).
 * Lien classique (pas de JavaScript) : la route /auth/google redirige vers Google.
 */
export function GoogleButton({ label = "Continuer avec Google" }: { label?: string }) {
  if (!isGoogleAuthEnabled()) return null;
  return <GoogleLink label={label} />;
}

const ERRORS: Record<string, string> = {
  "google-indisponible": "La connexion avec Google n'est pas encore disponible.",
  "google-annule": "Connexion avec Google annulée.",
  "google-session-expiree": "La connexion avec Google a expiré. Réessayez.",
  "google-echec": "La connexion avec Google a échoué. Réessayez.",
  "google-suspendu": "Ce compte est suspendu. Contactez le support Kaabo.",
};

export function AuthErrorBanner({ code }: { code?: string }) {
  const message = code ? ERRORS[code] : undefined;
  if (!message) return null;
  return (
    <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
      {message}
    </div>
  );
}
