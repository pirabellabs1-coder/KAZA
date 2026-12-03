"use server";

/**
 * Double authentification (TOTP) — Cognito.
 * Remplace les appels navigateur à supabase.auth.mfa (two-factor-card.tsx).
 */

import { createClient } from "@/lib/db/server";

type Result<T = undefined> = { success: true; data?: T } | { success: false; error: string };

export async function getTotpStatus(): Promise<{ enabled: boolean }> {
  const db = await createClient();
  const { data, error } = await db.auth.mfa.listFactors();
  if (error) return { enabled: false };
  return { enabled: (data?.totp ?? []).length > 0 };
}

/** Démarre l'activation : renvoie le QR code (data URI SVG) et la clé secrète. */
export async function startTotpEnrollment(): Promise<Result<{ qrCode: string; secret: string }>> {
  const db = await createClient();
  const { data, error } = await db.auth.mfa.enroll({ factorType: "totp", issuer: "Kaabo" });
  if (error || !data) {
    return { success: false, error: error?.message ?? "Impossible de démarrer l'activation." };
  }
  return { success: true, data: { qrCode: data.totp.qr_code, secret: data.totp.secret } };
}

/** Vérifie le premier code de l'application et active la 2FA. */
export async function confirmTotpEnrollment(code: string): Promise<Result> {
  const cleaned = (code ?? "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(cleaned)) {
    return { success: false, error: "Entrez le code à 6 chiffres de votre application." };
  }
  const db = await createClient();
  const { error } = await db.auth.mfa.verify({ factorId: "totp", challengeId: "enroll", code: cleaned });
  if (error) return { success: false, error: "Code incorrect ou expiré. Réessayez." };
  return { success: true };
}

/** Désactive la 2FA : exige le mot de passe ET un code valide (ré-authentification). */
export async function disableTotp(password: string, code: string): Promise<Result> {
  const cleaned = (code ?? "").replace(/\s/g, "");
  if (!password || !/^\d{6}$/.test(cleaned)) {
    return { success: false, error: "Saisissez votre mot de passe et le code à 6 chiffres." };
  }
  const db = await createClient();
  const { error } = await db.auth.mfa.unenroll({ factorId: "totp", password, code: cleaned });
  if (error) return { success: false, error: error.message ?? "Impossible de désactiver la 2FA." };
  return { success: true };
}
