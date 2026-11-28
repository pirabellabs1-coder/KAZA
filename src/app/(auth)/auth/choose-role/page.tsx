import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { landingFor } from "@/lib/auth/landing";
import { createAdminClient } from "@/lib/db/admin";
import { createClient } from "@/lib/db/server";

import { ChooseRoleForm } from "./choose-role-form";

export const metadata: Metadata = { title: "Choisissez votre profil" };
export const dynamic = "force-dynamic";

/** Dernière étape d'une inscription avec Google : choix du profil. */
export default async function ChooseRolePage() {
  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect("/login");

  const { data: profile } = await createAdminClient()
    .from("users")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();
  if (profile) redirect(landingFor((profile as { role?: string }).role));

  return <ChooseRoleForm firstName={user.user_metadata.first_name ?? ""} />;
}
