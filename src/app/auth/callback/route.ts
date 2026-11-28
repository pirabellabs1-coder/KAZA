import { timingSafeEqual } from "node:crypto";

import { type NextRequest, NextResponse } from "next/server";

import { CognitoAuth, cognitoAdmin, type CookieAdapter } from "@/lib/auth/cognito";
import { exchangeCode, isGoogleAuthEnabled, OAUTH_COOKIE } from "@/lib/auth/google-oauth";
import { landingFor } from "@/lib/auth/landing";
import { createAdminClient } from "@/lib/db/admin";

export const dynamic = "force-dynamic";

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Retour de Google (via Cognito) :
 *   1. contrôle du `state` et échange du code (PKCE) ;
 *   2. ouverture de la session Kaabo (cookies httpOnly) ;
 *   3. compte existant → Vue d'ensemble ; nouveau compte → choix du profil ;
 *      e-mail déjà inscrit avec mot de passe → pas de fusion automatique
 *      (évite la prise de contrôle d'un compte pré-créé), message explicite.
 */
export async function GET(req: NextRequest): Promise<Response> {
  const url = new URL(req.url);
  const toLogin = (code: string) => {
    const r = NextResponse.redirect(new URL(`/login?erreur=${code}`, url.origin));
    r.cookies.delete({ name: OAUTH_COOKIE, path: "/auth" });
    return r;
  };

  if (!isGoogleAuthEnabled()) return toLogin("google-indisponible");
  if (url.searchParams.get("error")) return toLogin("google-annule");

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  let saved: { state?: string; verifier?: string } = {};
  try {
    saved = JSON.parse(req.cookies.get(OAUTH_COOKIE)?.value ?? "{}");
  } catch {
    saved = {};
  }
  if (!code || !state || !saved.state || !saved.verifier || !safeEqual(state, saved.state)) {
    return toLogin("google-session-expiree");
  }

  const tokens = await exchangeCode(code, saved.verifier);
  if (!tokens?.id_token || !tokens.access_token) return toLogin("google-echec");

  // Session : les cookies sont écrits sur la réponse finale.
  const writes: { name: string; value: string | null; options?: Parameters<CookieAdapter["set"]>[2] }[] = [];
  const adapter: CookieAdapter = {
    get: (name) => req.cookies.get(name)?.value,
    set: (name, value, options) => writes.push({ name, value, options }),
    delete: (name) => writes.push({ name, value: null }),
  };
  const auth = new CognitoAuth(adapter);
  auth.establishSession({
    IdToken: tokens.id_token,
    AccessToken: tokens.access_token,
    RefreshToken: tokens.refresh_token,
    ExpiresIn: tokens.expires_in,
  });
  const user = await auth.currentUser();
  if (!user?.email) return toLogin("google-echec");

  const admin = createAdminClient();
  const { data: profile } = await admin.from("users").select("role").eq("id", user.id).maybeSingle();

  let destination: string;
  if (profile) {
    destination = landingFor((profile as { role?: string }).role);
  } else {
    const { data: sameEmail } = await admin
      .from("users")
      .select("id")
      .eq("email", user.email.trim().toLowerCase())
      .maybeSingle();
    if (sameEmail) {
      // Compte mot de passe existant : on n'ouvre pas de session Google
      // séparée et on supprime l'utilisateur fédéré tout juste créé.
      await cognitoAdmin.deleteUser(user.id);
      return toLogin("google-compte-existant");
    }
    destination = "/auth/choose-role";
  }

  const res = NextResponse.redirect(new URL(destination, url.origin));
  for (const w of writes) {
    if (w.value === null) res.cookies.delete(w.name);
    else res.cookies.set(w.name, w.value, w.options);
  }
  res.cookies.delete({ name: OAUTH_COOKIE, path: "/auth" });
  return res;
}
