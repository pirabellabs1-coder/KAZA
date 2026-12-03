"use server";

/**
 * Fin d'inscription d'un compte créé avec Google sans profil choisi à
 * l'avance : choix du profil (une seule fois), puis création du profil Kaabo.
 */

import { createGoogleProfile, isSignupRole } from "@/lib/auth/google-profile";
import { landingFor } from "@/lib/auth/landing";
import { createAdminClient } from "@/lib/db/admin";
import { createClient } from "@/lib/db/server";

export async function completeGoogleSignup(
  role: string,
): Promise<{ success: true; redirectTo: string } | { success: false; error: string }> {
  if (!isSignupRole(role)) return { success: false, error: "Profil invalide." };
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

  const ok = await createGoogleProfile({
    userId: user.id,
    email: user.email,
    firstName: user.user_metadata.first_name ?? "",
    lastName: user.user_metadata.last_name ?? "",
    role,
  });
  if (!ok) return { success: false, error: "Impossible d'enregistrer votre profil. Réessayez." };

  // Nouveaux jetons pour que le rôle figure dans la session.
  await db.auth.refresh();
  return { success: true, redirectTo: landingFor(role) };
}
