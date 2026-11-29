"use server";

// =============================================================================
// Kaabo - Visit Requests (Server Actions)
//
// Le locataire demande une visite, le proprietaire l'accepte ou la refuse.
// Toute transition de statut declenche une notification a la contrepartie.
// Retour : `ActionResult<VisitRequest>`.
// =============================================================================

import { revalidatePath } from "next/cache";
import type { SupabaseClient } from "@/lib/db/types";

import { createClient } from "@/lib/db/server";
import { displayName, notifyUser } from "@/lib/notifications/events";
import { rateLimit, TOO_MANY } from "@/lib/security/rate-limit";
import { track } from "@/lib/analytics/track";
import type { VisitRequest } from "@/types/properties";
import { visitRequestSchema } from "@/validators/property";

import { type ActionResult } from "./notifications";
import { isPubliclyVisible } from "@/lib/listings/visibility";

// TODO: type manquant - voir note dans `properties.ts` (Database sans Relationships).
async function getLooseClient(): Promise<SupabaseClient> {
  return (await createClient()) as unknown as SupabaseClient;
}

interface RequestVisitInput {
  propertyId: string;
  requestedDate: string; // ISO date YYYY-MM-DD
  requestedTime?: string; // HH:MM
  message?: string;
}

// ---------------------------------------------------------------------------
// Locataire : demander une visite
// ---------------------------------------------------------------------------

/**
 * Cree une demande de visite (statut PENDING) et notifie le proprietaire.
 * L'utilisateur ne peut pas demander a visiter sa propre annonce.
 */
export async function requestVisit(
  input: RequestVisitInput
): Promise<ActionResult<VisitRequest>> {
  const parsed = visitRequestSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Donnees invalides.",
    };
  }

  const supabase = await getLooseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { success: false, error: "Vous devez etre connecte." };
  }

  const { data: property, error: propertyError } = await supabase
    .from("properties")
    .select("id, owner_id, title, status, approved_at")
    .eq("id", parsed.data.propertyId)
    .maybeSingle();

  // Annonce non publique : même réponse qu'une annonce inexistante.
  if (
    propertyError ||
    !property ||
    !isPubliclyVisible({ status: property.status, approvedAt: (property as { approved_at?: string | null }).approved_at ?? null })
  ) {
    return { success: false, error: "Annonce introuvable." };
  }

  // Anti-abus : 10 demandes de visite par heure et par compte.
  if (!(await rateLimit("visit-request", 10, 3_600_000, user.id))) {
    return { success: false, error: TOO_MANY };
  }

  if (property.owner_id === user.id) {
    return {
      success: false,
      error: "Vous ne pouvez pas demander a visiter votre propre annonce.",
    };
  }

  // Anti-doublon : pas deux demandes PENDING simultanees sur le meme bien.
  const { data: existing } = await supabase
    .from("visit_requests")
    .select("id")
    .eq("property_id", property.id)
    .eq("tenant_id", user.id)
    .eq("status", "PENDING")
    .maybeSingle();

  if (existing) {
    return {
      success: false,
      error:
        "Vous avez deja une demande de visite en attente sur ce bien.",
    };
  }

  const insert = {
    property_id: property.id,
    tenant_id: user.id,
    requested_date: parsed.data.requestedDate,
    requested_time: parsed.data.requestedTime ?? "10:00",
    message: parsed.data.message ?? null,
    status: "PENDING",
  };

  const { data, error } = await supabase
    .from("visit_requests")
    .insert(insert)
    .select()
    .single();

  if (error || !data) {
    return {
      success: false,
      error: "Impossible d'enregistrer la demande de visite.",
    };
  }

  // Tracking analytics — best-effort, n'interrompt jamais le flow.
  await track({
    eventType: "VISIT_REQUESTED",
    metadata: { property_id: property.id, visit_id: data.id },
  });

  // La demande est enregistrée : une notification pour le propriétaire, une
  // confirmation pour le demandeur. Un échec d'envoi n'annule pas la demande.
  const requesterName = await displayName(user.id, "Un visiteur");
  const when = `${new Date(parsed.data.requestedDate).toLocaleDateString("fr-FR")} à ${parsed.data.requestedTime ?? "10:00"}`;
  const visitId = (data as { id: string }).id;
  await notifyUser({
    userId: property.owner_id,
    actorId: user.id,
    type: "visit_request",
    title: "Nouvelle demande de visite",
    body: `${requesterName} souhaite visiter « ${property.title} » le ${when}.`,
    link: "/owner/visits",
    eventRef: `visit:${visitId}:requested`,
    email: {
      subject: `Nouvelle demande de visite : ${property.title}`,
      paragraphs: [`${requesterName} souhaite visiter votre bien.`],
      rows: [
        { label: "Bien", value: property.title },
        { label: "Visiteur", value: requesterName },
        { label: "Date proposée", value: when },
      ],
      buttonLabel: "Répondre à la demande",
    },
  });
  await notifyUser({
    userId: user.id,
    type: "system",
    title: "Demande de visite envoyée",
    body: `Votre demande pour « ${property.title} » (${when}) a été transmise au propriétaire.`,
    link: "/tenant/visits",
    eventRef: `visit:${visitId}:confirmation`,
    email: {
      subject: `Demande de visite envoyée : ${property.title}`,
      paragraphs: [
        "Votre demande de visite a bien été transmise au propriétaire. Vous serez prévenu dès qu'il répond.",
        "Rappel de sécurité : ne versez aucune somme avant d'avoir visité le logement.",
      ],
      rows: [
        { label: "Bien", value: property.title },
        { label: "Date demandée", value: when },
      ],
      buttonLabel: "Suivre ma demande",
    },
  });

  revalidatePath(`/properties/${property.id}`);
  revalidatePath("/owner/visits");
  revalidatePath("/tenant/visits");
  return { success: true, data: data as unknown as VisitRequest };
}

// ---------------------------------------------------------------------------
// Proprietaire : accepter / refuser
// ---------------------------------------------------------------------------

async function transitionVisit(
  id: string,
  nextStatus: "CONFIRMED" | "CANCELLED",
  notification: {
    type: "VISIT_CONFIRMED" | "VISIT_REJECTED";
    title: string;
    body: string;
  }
): Promise<ActionResult<VisitRequest>> {
  const supabase = await getLooseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { success: false, error: "Vous devez etre connecte." };
  }

  const { data: visit, error: fetchError } = await supabase
    .from("visit_requests")
    .select("id, tenant_id, property_id, properties!inner(owner_id, title)")
    .eq("id", id)
    .maybeSingle();

  if (fetchError || !visit) {
    return { success: false, error: "Demande de visite introuvable." };
  }

  // Supabase typage de la jointure : on cast prudemment.
  const ownerId = (visit as unknown as { properties: { owner_id: string } })
    .properties.owner_id;

  if (ownerId !== user.id) {
    return {
      success: false,
      error: "Vous n'etes pas autorise a modifier cette demande.",
    };
  }

  const { data, error } = await supabase
    .from("visit_requests")
    .update({ status: nextStatus })
    .eq("id", id)
    .select()
    .single();

  if (error || !data) {
    return { success: false, error: "Impossible de mettre a jour la visite." };
  }

  const propertyTitle =
    (visit as unknown as { properties: { title?: string } }).properties.title ?? "le bien";
  await notifyUser({
    userId: visit.tenant_id,
    actorId: user.id,
    type: notification.type === "VISIT_CONFIRMED" ? "visit_accepted" : "visit_rejected",
    title: notification.title,
    body: `${notification.body} (« ${propertyTitle} »)`,
    link: "/tenant/visits",
    eventRef: `visit:${id}:${nextStatus.toLowerCase()}`,
    email: {
      subject: `${notification.title} : ${propertyTitle}`,
      paragraphs: [notification.body],
      rows: [{ label: "Bien", value: propertyTitle }],
      buttonLabel: "Voir ma visite",
    },
  });

  revalidatePath("/owner/visits");
  revalidatePath("/tenant/visits");
  return { success: true, data: data as unknown as VisitRequest };
}

/** Le proprietaire accepte la demande de visite. */
export async function acceptVisit(id: string): Promise<ActionResult<VisitRequest>> {
  return transitionVisit(id, "CONFIRMED", {
    type: "VISIT_CONFIRMED",
    title: "Visite confirmée",
    body: "Le propriétaire a confirmé votre demande de visite.",
  });
}

/** Le proprietaire refuse la demande de visite. */
export async function rejectVisit(id: string): Promise<ActionResult<VisitRequest>> {
  return transitionVisit(id, "CANCELLED", {
    type: "VISIT_REJECTED",
    title: "Visite refusée",
    body: "Le propriétaire ne peut pas donner suite à votre demande de visite.",
  });
}

// ---------------------------------------------------------------------------
// Locataire ou proprietaire : annuler
// ---------------------------------------------------------------------------

/**
 * Annule une visite. Aussi bien le locataire que le proprietaire peuvent
 * annuler avant la date prevue. La contrepartie recoit une notification.
 */
export async function cancelVisit(id: string): Promise<ActionResult<VisitRequest>> {
  const supabase = await getLooseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { success: false, error: "Vous devez etre connecte." };
  }

  const { data: visit, error: fetchError } = await supabase
    .from("visit_requests")
    .select("id, tenant_id, properties!inner(owner_id, title)")
    .eq("id", id)
    .maybeSingle();

  if (fetchError || !visit) {
    return { success: false, error: "Demande de visite introuvable." };
  }

  const ownerId = (visit as unknown as { properties: { owner_id: string } })
    .properties.owner_id;

  const isOwner = ownerId === user.id;
  const isTenant = visit.tenant_id === user.id;

  if (!isOwner && !isTenant) {
    return {
      success: false,
      error: "Vous n'etes pas autorise a annuler cette visite.",
    };
  }

  const { data, error } = await supabase
    .from("visit_requests")
    .update({ status: "CANCELLED" })
    .eq("id", id)
    .in("status", ["PENDING", "CONFIRMED"])
    .select()
    .single();

  if (error || !data) {
    return { success: false, error: "Impossible d'annuler la visite." };
  }

  const cancelledTitle =
    (visit as unknown as { properties: { title?: string } }).properties.title ?? "le bien";
  await notifyUser({
    userId: isOwner ? visit.tenant_id : ownerId,
    actorId: user.id,
    type: "visit_rejected",
    title: "Visite annulée",
    body: `La visite de « ${cancelledTitle} » a été annulée par ${isOwner ? "le propriétaire" : "le visiteur"}.`,
    link: isOwner ? "/tenant/visits" : "/owner/visits",
    eventRef: `visit:${id}:cancelled`,
    email: {
      subject: `Visite annulée : ${cancelledTitle}`,
      paragraphs: [`La visite prévue a été annulée par ${isOwner ? "le propriétaire" : "le visiteur"}.`],
      rows: [{ label: "Bien", value: cancelledTitle }],
      buttonLabel: "Voir mes visites",
    },
  });

  revalidatePath("/owner/visits");
  revalidatePath("/tenant/visits");
  return { success: true, data: data as unknown as VisitRequest };
}

// ---------------------------------------------------------------------------
// Proprietaire : reprogrammer une visite (proposer une nouvelle date)
// ---------------------------------------------------------------------------

/**
 * Le proprietaire propose une nouvelle date pour une visite. Met a jour
 * `requested_date`, repasse la visite en CONFIRMED et notifie le locataire.
 */
export async function rescheduleVisit(
  id: string,
  newDate: string,
): Promise<ActionResult<VisitRequest>> {
  if (!id || !newDate) {
    return { success: false, error: "Date invalide." };
  }
  const supabase = await getLooseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { success: false, error: "Vous devez etre connecte." };
  }

  const { data: visit, error: fetchError } = await supabase
    .from("visit_requests")
    .select("id, tenant_id, property_id, properties!inner(owner_id, title)")
    .eq("id", id)
    .maybeSingle();
  if (fetchError || !visit) {
    return { success: false, error: "Demande de visite introuvable." };
  }

  const ownerId = (visit as unknown as { properties: { owner_id: string } })
    .properties.owner_id;
  if (ownerId !== user.id) {
    return {
      success: false,
      error: "Vous n'etes pas autorise a modifier cette demande.",
    };
  }

  const { data, error } = await supabase
    .from("visit_requests")
    .update({ requested_date: newDate, status: "CONFIRMED" })
    .eq("id", id)
    .select()
    .single();
  if (error || !data) {
    return { success: false, error: "Impossible de reprogrammer la visite." };
  }

  const dateLabel = new Date(newDate).toLocaleDateString("fr-FR");
  const rescheduledTitle =
    (visit as unknown as { properties: { title?: string } }).properties.title ?? "le bien";
  await notifyUser({
    userId: visit.tenant_id,
    actorId: user.id,
    type: "visit_accepted",
    title: "Visite reprogrammée",
    body: `Le propriétaire propose une nouvelle date pour « ${rescheduledTitle} » : ${dateLabel}.`,
    link: "/tenant/visits",
    eventRef: `visit:${id}:rescheduled`,
    email: {
      subject: `Nouvelle date de visite : ${rescheduledTitle}`,
      paragraphs: ["Le propriétaire propose une nouvelle date pour votre visite."],
      rows: [
        { label: "Bien", value: rescheduledTitle },
        { label: "Nouvelle date", value: dateLabel },
      ],
      buttonLabel: "Voir ma visite",
    },
  });

  revalidatePath("/owner/visits");
  revalidatePath("/tenant/visits");
  return { success: true, data: data as VisitRequest };
}
