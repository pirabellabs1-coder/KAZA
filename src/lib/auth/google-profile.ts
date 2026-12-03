import "server-only";

import { cognitoAdmin } from "@/lib/auth/cognito";
import { SIGNUP_ROLES, type SignupRole } from "@/lib/auth/landing";
import { getPool } from "@/lib/db/pool";

export function isSignupRole(role: unknown): role is SignupRole {
  return typeof role === "string" && (SIGNUP_ROLES as readonly string[]).includes(role);
}

/**
 * Crée le profil Kaabo d'un compte Google : rôle dans Cognito, puis
 * auth.users (le trigger crée public.users). Idempotent.
 */
export async function createGoogleProfile(input: {
  userId: string;
  email: string;
  firstName: string;
  lastName: string;
  role: SignupRole;
}): Promise<boolean> {
  const meta = {
    provider: "google",
    role: input.role,
    first_name: input.firstName,
    last_name: input.lastName,
  };
  const upd = await cognitoAdmin.updateUserById(input.userId, { user_metadata: meta });
  if (upd.error) return false;
  await getPool().query(
    `INSERT INTO auth.users (id, email, raw_user_meta_data, email_confirmed_at)
     VALUES ($1, $2, $3::jsonb, NOW())
     ON CONFLICT (id) DO NOTHING`,
    [input.userId, input.email.trim().toLowerCase(), JSON.stringify(meta)],
  );
  return true;
}
