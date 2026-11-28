import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { JwtRsaVerifier } from "aws-jwt-verify";

/**
 * Connexion « Continuer avec Google » en DIRECT avec Google (OAuth 2.0 /
 * OpenID Connect, code + PKCE + state + nonce). L'écran Google affiche
 * l'application Kaabo et revient sur https://<site>/auth/callback.
 *
 * Variables :
 *   GOOGLE_AUTH_ENABLED=true
 *   GOOGLE_CLIENT_ID       (public)
 *   GOOGLE_CLIENT_SECRET   (SSM SecureString)
 *   NEXT_PUBLIC_SITE_URL   ex. https://immo-kaabo.com
 */

export const OAUTH_COOKIE = "kaza-oauth";

export function isGoogleAuthEnabled(): boolean {
  return (
    process.env.GOOGLE_AUTH_ENABLED === "true" &&
    Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET)
  );
}

/** Origine publique du site (derrière Caddy, req.url porte l'adresse interne 0.0.0.0:3000). */
export function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3001").replace(/\/+$/, "");
}

export function callbackUrl(): string {
  return `${siteUrl()}/auth/callback`;
}

const b64url = (buf: Buffer) => buf.toString("base64url");

/** Prépare la redirection vers Google : URL + valeurs à garder en cookie. */
export function buildGoogleAuthorizeUrl(): { url: string; state: string; verifier: string; nonce: string } {
  const state = b64url(randomBytes(24));
  const nonce = b64url(randomBytes(24));
  const verifier = b64url(randomBytes(48));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID ?? "",
    redirect_uri: callbackUrl(),
    response_type: "code",
    scope: "openid email profile",
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  return { url: `https://accounts.google.com/o/oauth2/v2/auth?${params}`, state, verifier, nonce };
}

export interface GoogleIdentity {
  sub: string;
  email: string;
  firstName: string;
  lastName: string;
}

const globalForGoogle = globalThis as unknown as {
  __kazaGoogleVerifier?: ReturnType<typeof JwtRsaVerifier.create>;
};

function googleVerifier() {
  return (globalForGoogle.__kazaGoogleVerifier ??= JwtRsaVerifier.create([
    {
      issuer: "https://accounts.google.com",
      audience: process.env.GOOGLE_CLIENT_ID ?? "",
      jwksUri: "https://www.googleapis.com/oauth2/v3/certs",
    },
    {
      issuer: "accounts.google.com",
      audience: process.env.GOOGLE_CLIENT_ID ?? "",
      jwksUri: "https://www.googleapis.com/oauth2/v3/certs",
    },
  ]));
}

/**
 * Échange le code contre l'ID token Google, vérifie sa signature (clés
 * publiques Google), l'audience, l'émetteur, l'expiration, le nonce et que
 * l'e-mail est vérifié par Google.
 */
export async function exchangeAndVerify(
  code: string,
  verifier: string,
  expectedNonce: string,
): Promise<{ ok: true; identity: GoogleIdentity } | { ok: false; reason: string }> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: process.env.GOOGLE_CLIENT_ID ?? "",
      client_secret: process.env.GOOGLE_CLIENT_SECRET ?? "",
      redirect_uri: callbackUrl(),
      code_verifier: verifier,
    }),
    cache: "no-store",
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; error_description?: string };
    // Motif seul (jamais de jeton ni de secret dans les journaux).
    console.error("[google-oauth] échange du code:", res.status, body.error, body.error_description);
    return { ok: false, reason: body.error ?? `http_${res.status}` };
  }
  const { id_token } = (await res.json()) as { id_token?: string };
  if (!id_token) return { ok: false, reason: "no_id_token" };

  try {
    const claims = (await googleVerifier().verify(id_token)) as unknown as {
      sub: string;
      email?: string;
      email_verified?: boolean | string;
      given_name?: string;
      family_name?: string;
      nonce?: string;
    };
    if (claims.nonce !== expectedNonce) return { ok: false, reason: "nonce" };
    const verified = claims.email_verified === true || claims.email_verified === "true";
    if (!claims.email || !verified) return { ok: false, reason: "email_not_verified" };
    return {
      ok: true,
      identity: {
        sub: claims.sub,
        email: claims.email.trim().toLowerCase(),
        firstName: claims.given_name ?? "",
        lastName: claims.family_name ?? "",
      },
    };
  } catch (err) {
    console.error("[google-oauth] jeton Google invalide:", (err as Error).message);
    return { ok: false, reason: "invalid_token" };
  }
}
