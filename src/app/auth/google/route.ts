import { type NextRequest, NextResponse } from "next/server";

import { buildGoogleAuthorizeUrl, isGoogleAuthEnabled, OAUTH_COOKIE, siteUrl } from "@/lib/auth/google-oauth";
import { isSignupRole } from "@/lib/auth/google-profile";

export const dynamic = "force-dynamic";

/**
 * Départ « Continuer avec Google » : redirection directe vers Google.
 * `?role=TENANT` (depuis le formulaire d'inscription) : profil déjà choisi,
 * utilisé seulement si le compte Google est nouveau.
 */
export async function GET(req: NextRequest): Promise<Response> {
  if (!isGoogleAuthEnabled()) {
    return NextResponse.redirect(new URL("/login?erreur=google-indisponible", siteUrl()));
  }
  const role = req.nextUrl.searchParams.get("role");
  const { url, state, verifier, nonce } = buildGoogleAuthorizeUrl();
  const res = NextResponse.redirect(url);
  // state + vérificateur PKCE + nonce, contrôlés au retour (CSRF, rejeu).
  res.cookies.set(
    OAUTH_COOKIE,
    JSON.stringify({ state, verifier, nonce, ...(isSignupRole(role) ? { role } : {}) }),
    {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/auth",
      maxAge: 600,
    },
  );
  return res;
}
