import { timingSafeEqual } from "node:crypto";

import { type NextRequest, NextResponse } from "next/server";

import { CognitoAuth, cognitoAdmin, type CookieAdapter } from "@/lib/auth/cognito";
import { exchangeAndVerify, isGoogleAuthEnabled, OAUTH_COOKIE, siteUrl } from "@/lib/auth/google-oauth";
import { createGoogleProfile, isSignupRole } from "@/lib/auth/google-profile";
import { landingFor } from "@/lib/auth/landing";
import { createAdminClient } from "@/lib/db/admin";
import { getPool } from "@/lib/db/pool";

export const dynamic = "force-dynamic";

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Retour de Google :
 *   1. contrôle du `state`, échange du code (PKCE), vérification de l'ID
 *      token Google (signature, audience, nonce, e-mail vérifié) ;
 *   2. compte Kaabo existant avec cet e-mail (y compris créé par e-mail +
 *      mot de passe) → connexion à CE compte ; à la première liaison Google,
 *      les autres sessions ouvertes sont révoquées ;
 *   3. aucun compte → création ; profil choisi à l'inscription (cookie)
 *      ou, à défaut, page de choix du profil.
 */
export async function GET(req: NextRequest): Promise<Response> {
  const url = new URL(req.url);
  const toLogin = (code: string) => {
    const r = NextResponse.redirect(new URL(`/login?erreur=${code}`, siteUrl()));
    r.cookies.delete({ name: OAUTH_COOKIE, path: "/auth" });
    return r;
  };

  if (!isGoogleAuthEnabled()) return toLogin("google-indisponible");
  if (url.searchParams.get("error")) return toLogin("google-annule");

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  let saved: { state?: string; verifier?: string; nonce?: string; role?: string } = {};
  try {
    saved = JSON.parse(req.cookies.get(OAUTH_COOKIE)?.value ?? "{}");
  } catch {
    saved = {};
  }
  if (!code || !state || !saved.state || !saved.verifier || !saved.nonce || !safeEqual(state, saved.state)) {
    return toLogin("google-session-expiree");
  }

  const verified = await exchangeAndVerify(code, saved.verifier, saved.nonce);
  if (!verified.ok) return toLogin("google-echec");
  const google = verified.identity;

  const admin = createAdminClient();
  const pool = getPool();
  const { data: existing } = await admin
    .from("users")
    .select("id, role")
    .eq("email", google.email)
    .maybeSingle();

  let userId: string;
  let destination: string;
  if (existing) {
    const row = existing as { id: string; role?: string };
    userId = row.id;
    const link = await pool.query<{ google_sub: string | null }>(
      `SELECT raw_user_meta_data->>'google_sub' AS google_sub FROM auth.users WHERE id = $1`,
      [userId],
    );
    const linkedSub = link.rows[0]?.google_sub ?? null;
    if (linkedSub && linkedSub !== google.sub) return toLogin("google-echec");
    if (!linkedSub) {
      // Première connexion Google sur ce compte : on mémorise le lien et on
      // ferme les sessions ouvertes ailleurs (protection si quelqu'un avait
      // créé ce compte avec l'adresse de la personne avant elle).
      await pool.query(
        `UPDATE auth.users
            SET raw_user_meta_data = raw_user_meta_data || jsonb_build_object('google_sub', $2::text),
                email_confirmed_at = COALESCE(email_confirmed_at, NOW()), updated_at = NOW()
          WHERE id = $1`,
        [userId, google.sub],
      );
      await cognitoAdmin.globalSignOut(userId);
    }
    destination = landingFor(row.role);
  } else {
    const sub = await cognitoAdmin.createGoogleUser(google);
    if (!sub) return toLogin("google-echec");
    userId = sub;
    destination = "/auth/choose-role";
    // Profil déjà choisi sur le formulaire d'inscription : on le crée tout de
    // suite (avant l'ouverture de session, pour que le rôle soit dans les jetons).
    if (isSignupRole(saved.role)) {
      const created = await createGoogleProfile({
        userId,
        email: google.email,
        firstName: google.firstName,
        lastName: google.lastName,
        role: saved.role,
      });
      if (created) destination = landingFor(saved.role);
    }
  }

  // Session Kaabo (cookies httpOnly) écrite sur la réponse finale.
  const writes: { name: string; value: string | null; options?: Parameters<CookieAdapter["set"]>[2] }[] = [];
  const adapter: CookieAdapter = {
    get: (name) => req.cookies.get(name)?.value,
    set: (name, value, options) => writes.push({ name, value, options }),
    delete: (name) => writes.push({ name, value: null }),
  };
  const session = await new CognitoAuth(adapter).signInWithGoogleProof(userId);
  if (!session.ok) {
    console.error("[google-oauth] ouverture de session:", session.error);
    return toLogin(/suspendu/i.test(session.error ?? "") ? "google-suspendu" : "google-echec");
  }

  const res = NextResponse.redirect(new URL(destination, siteUrl()));
  for (const w of writes) {
    if (w.value === null) res.cookies.delete(w.name);
    else res.cookies.set(w.name, w.value, w.options);
  }
  res.cookies.delete({ name: OAUTH_COOKIE, path: "/auth" });
  return res;
}
