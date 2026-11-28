"use server";

/**
 * Fin d'inscription d'un compte créé avec Google : choix du profil (une seule
 * fois), puis création du profil Kaabo (auth.users → trigger → public.users).
 */

import { cognitoAdmin } from "@/lib/auth/cognito";
import { landingFor, SIGNUP_ROLES, type SignupRole } from "@/lib/auth/landing";
import { createAdminClient } from "@/lib/db/admin";
import { getPool } from "@/lib/db/pool";
import { createClient } from "@/lib/db/server";

export async function completeGoogleSignup(
  role: string,
): Promise<{ success: true; redirectTo: string } | { success: false; error: string }> {
  if (!(SIGNUP_ROLES as readonly string[]).includes(role)) {
    return { success: false, error: "Profil invalide." };
  }
  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user?.email) return { success: false, error: "Session expirée : reconnectez-vous avec Google." };

  // Le profil ne se choisit qu'une fois.
  const { data: existing } = await createAdminClient()
    .from("users")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();
  if (existing) {
    return { success: true, redirectTo: landingFor((existing as { role?: string }).role) };
  }

  const meta = {
    provider: "google",
    role: role as SignupRole,
    first_name: user.user_metadata.first_name ?? "",
    last_name: user.user_metadata.last_name ?? "",
  };

  const upd = await cognitoAdmin.updateUserById(user.id, { user_metadata: meta });
  if (upd.error) return { success: false, error: "Impossible d'enregistrer votre profil. Réessayez." };

  await getPool().query(
    `INSERT INTO auth.users (id, email, raw_user_meta_data, email_confirmed_at)
     VALUES ($1, $2, $3::jsonb, NOW())
     ON CONFLICT (id) DO NOTHING`,
    [user.id, user.email.trim().toLowerCase(), JSON.stringify(meta)],
  );

  // Nouveaux jetons pour que le rôle figure dans la session.
  await db.auth.refresh();
  return { success: true, redirectTo: landingFor(role) };
}
