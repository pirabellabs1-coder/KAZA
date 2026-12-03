import { redirect } from "next/navigation";

/**
 * L'ancien lien de réinitialisation (Supabase) n'existe plus : la
 * réinitialisation se fait par code email sur /forgot-password.
 */
export default function ResetPasswordPage() {
  redirect("/forgot-password");
}
