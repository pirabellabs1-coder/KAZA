import { NextResponse } from "next/server";

import { buildGoogleAuthorizeUrl, isGoogleAuthEnabled, OAUTH_COOKIE } from "@/lib/auth/google-oauth";

export const dynamic = "force-dynamic";

/** Départ « Continuer avec Google » : redirection directe vers Google. */
export async function GET(req: Request): Promise<Response> {
  const origin = new URL(req.url).origin;
  if (!isGoogleAuthEnabled()) {
    return NextResponse.redirect(new URL("/login?erreur=google-indisponible", origin));
  }
  const { url, state, verifier, nonce } = buildGoogleAuthorizeUrl();
  const res = NextResponse.redirect(url);
  // state + vérificateur PKCE + nonce, contrôlés au retour (CSRF, rejeu).
  res.cookies.set(OAUTH_COOKIE, JSON.stringify({ state, verifier, nonce }), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/auth",
    maxAge: 600,
  });
  return res;
}
