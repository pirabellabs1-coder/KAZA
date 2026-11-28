import "server-only";

import { createHash, randomBytes } from "node:crypto";

/**
 * Connexion « Continuer avec Google » via la fédération Cognito (Hosted UI
 * OAuth 2.0, code + PKCE, client public sans secret).
 *
 * Variables :
 *   GOOGLE_AUTH_ENABLED=true     affiche le bouton (fournisseur Google configuré dans Cognito)
 *   COGNITO_DOMAIN               ex. https://immo-kaabo.auth.eu-north-1.amazoncognito.com
 *   NEXT_PUBLIC_SITE_URL         ex. https://immo-kaabo.com (URL de retour /auth/callback)
 */

export const OAUTH_COOKIE = "kaza-oauth";

export function isGoogleAuthEnabled(): boolean {
  return (
    process.env.GOOGLE_AUTH_ENABLED === "true" &&
    Boolean(process.env.COGNITO_DOMAIN && process.env.COGNITO_CLIENT_ID)
  );
}

function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3001").replace(/\/+$/, "");
}

export function callbackUrl(): string {
  return `${siteUrl()}/auth/callback`;
}

const b64url = (buf: Buffer) => buf.toString("base64url");

/** Prépare la redirection vers Google : URL + valeurs à garder en cookie. */
export function buildGoogleAuthorizeUrl(): { url: string; state: string; verifier: string } {
  const state = b64url(randomBytes(24));
  const verifier = b64url(randomBytes(48));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const params = new URLSearchParams({
    identity_provider: "Google",
    response_type: "code",
    client_id: process.env.COGNITO_CLIENT_ID ?? "",
    redirect_uri: callbackUrl(),
    scope: "openid email profile",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return { url: `${process.env.COGNITO_DOMAIN}/oauth2/authorize?${params}`, state, verifier };
}

export interface OAuthTokens {
  id_token: string;
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

/** Échange le code d'autorisation contre les jetons Cognito. */
export async function exchangeCode(code: string, verifier: string): Promise<OAuthTokens | null> {
  const res = await fetch(`${process.env.COGNITO_DOMAIN}/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: process.env.COGNITO_CLIENT_ID ?? "",
      code,
      redirect_uri: callbackUrl(),
      code_verifier: verifier,
    }),
    cache: "no-store",
  });
  if (!res.ok) {
    console.error("[google-oauth] échange du code:", res.status);
    return null;
  }
  return (await res.json()) as OAuthTokens;
}
