"use server";

/**
 * Vérification anti-fraude des médias d'une annonce.
 * - requestListingVerification : lancée par le propriétaire après publication
 *   (sa propre annonce uniquement) ou par un administrateur. L'analyse tourne
 *   en arrière-plan sur le serveur ; elle n'est jamais visible du propriétaire.
 * - getLatestVerification : rapport le plus récent, réservé aux admins.
 */

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { createAdminClient } from "@/lib/db/admin";
import { createClient } from "@/lib/db/server";
import { hasRunningVerification, runListingVerification } from "@/lib/verification/run";

const idSchema = z.string().uuid();

async function currentRole(): Promise<{ id: string; role: string | null } | null> {
  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return null;
  const { data } = await createAdminClient().from("users").select("role").eq("id", user.id).maybeSingle();
  return { id: user.id, role: (data as { role?: string } | null)?.role ?? null };
}

export async function requestListingVerification(
  propertyId: string,
): Promise<{ success: boolean; error?: string }> {
  if (!idSchema.safeParse(propertyId).success) return { success: false, error: "Annonce invalide." };
  const me = await currentRole();
  if (!me) return { success: false, error: "Vous devez être connecté." };

  if (me.role !== "ADMIN") {
    const { data: prop } = await createAdminClient()
      .from("properties")
      .select("owner_id")
      .eq("id", propertyId)
      .maybeSingle();
    if (!prop || (prop as { owner_id: string }).owner_id !== me.id) {
      return { success: false, error: "Non autorisé." };
    }
  }

  if (await hasRunningVerification(propertyId)) {
    return { success: true };
  }

  // Arrière-plan : la réponse part tout de suite, l'analyse continue sur le serveur.
  void runListingVerification(propertyId, me.id).then(() => {
    try {
      revalidatePath(`/admin/properties/${propertyId}`);
    } catch {
      /* hors contexte de requête */
    }
  });
  return { success: true };
}

export interface VerificationReport {
  id: string;
  status: "PENDING" | "RUNNING" | "DONE" | "ERROR";
  riskScore: number | null;
  verdict: "OK" | "A_VERIFIER" | "SUSPECT" | null;
  findings: {
    code: string;
    level: "info" | "warning" | "danger";
    title: string;
    detail: string;
    source: "auto" | "ia";
  }[];
  aiSummary: string | null;
  aiStatus: "DONE" | "DISABLED" | "ERROR" | "REFUSED" | null;
  aiModel: string | null;
  error: string | null;
  createdAt: string;
  completedAt: string | null;
}

export async function getLatestVerification(propertyId: string): Promise<VerificationReport | null> {
  if (!idSchema.safeParse(propertyId).success) return null;
  const me = await currentRole();
  if (!me || me.role !== "ADMIN") return null;

  const { data } = await createAdminClient()
    .from("listing_verifications")
    .select("id, status, risk_score, verdict, findings, ai_summary, ai_status, ai_model, error, created_at, completed_at")
    .eq("property_id", propertyId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!data) return null;
  const r = data as Record<string, unknown>;
  return {
    id: r.id as string,
    status: r.status as VerificationReport["status"],
    riskScore: (r.risk_score as number | null) ?? null,
    verdict: (r.verdict as VerificationReport["verdict"]) ?? null,
    findings: (r.findings as VerificationReport["findings"]) ?? [],
    aiSummary: (r.ai_summary as string | null) ?? null,
    aiStatus: (r.ai_status as VerificationReport["aiStatus"]) ?? null,
    aiModel: (r.ai_model as string | null) ?? null,
    error: (r.error as string | null) ?? null,
    createdAt: r.created_at as string,
    completedAt: (r.completed_at as string | null) ?? null,
  };
}
