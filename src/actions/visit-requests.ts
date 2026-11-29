"use server";

import "server-only";

// =============================================================================
// Kaabo — Server action : annulation d'une demande de visite par le locataire.
// Remplace l'ancien form POST vers /api/visits/{id}/cancel (route inexistante).
// =============================================================================

import { revalidatePath } from "next/cache";

import { cancelVisit } from "./visits";

import { createClient } from "@/lib/db/server";

/**
 * Annule une demande de visite. Sécurisé : ne met à jour que SA propre demande
 * (tenant_id = auth.uid()) et seulement si elle est encore PENDING/CONFIRMED.
 * Signature compatible form action (id lié via .bind, formData ignoré).
 */
export async function cancelVisitRequest(
  id: string,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- signature compatible form action (formData ignoré)
  _formData?: FormData,
): Promise<void> {
  if (!id) return;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return;

  // Seule une visite à venir du demandeur peut être annulée ; l'annulation
  // commune (cancelVisit) prévient le propriétaire.
  const { data: visit } = await supabase
    .from("visit_requests")
    .select("id")
    .eq("id", id)
    .eq("tenant_id", user.id)
    .in("status", ["PENDING", "CONFIRMED"])
    .maybeSingle();
  if (!visit) return;

  await cancelVisit(id);
  revalidatePath("/tenant/visits");
}
