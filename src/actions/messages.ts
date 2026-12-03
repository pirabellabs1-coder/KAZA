"use server";

// =============================================================================
// Kaabo - Messages (Server Actions)
//
// Messagerie 1-1 entre utilisateurs (locataires/proprietaires/etudiants).
// Une "conversation" est identifiee par la paire d'utilisateurs + un
// `propertyId` ou `roommateListingId` optionnel pour le contexte.
//
// L'arg `conversationId` cote client correspond ici a l'ID de l'autre
// utilisateur (recipientId). Le contexte propriete est optionnel.
// =============================================================================

import { revalidatePath } from "next/cache";
import type { SupabaseClient } from "@/lib/db/types";
import { z } from "zod";

import { createClient } from "@/lib/db/server";
import type { Message } from "@/types/properties";

import { displayName, notifyUser } from "@/lib/notifications/events";
import { rateLimit, TOO_MANY } from "@/lib/security/rate-limit";

import { type ActionResult } from "./notifications";
import { canViewListing } from "@/lib/listings/visibility";

// TODO: type manquant - voir note dans `properties.ts`.
async function getLooseClient(): Promise<SupabaseClient> {
  return (await createClient()) as unknown as SupabaseClient;
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const sendMessageSchema = z.object({
  conversationId: z.guid("Identifiant de conversation invalide."),
  content: z
    .string()
    .min(1, "Le message ne peut pas etre vide.")
    .max(2000, "Le message ne peut pas depasser 2000 caracteres."),
  propertyId: z.guid().optional(),
});

const startConversationSchema = z.object({
  recipientId: z.guid("Destinataire invalide."),
  propertyId: z.guid().optional(),
  content: z
    .string()
    .min(1, "Le message ne peut pas etre vide.")
    .max(2000, "Le message ne peut pas depasser 2000 caracteres."),
});

// ---------------------------------------------------------------------------
// sendMessage
// ---------------------------------------------------------------------------

interface SendMessageInput {
  conversationId: string;
  content: string;
  propertyId?: string;
}

/**
 * Envoie un message dans une conversation existante.
 * `conversationId` = identifiant de l'autre utilisateur (paire sender/recipient).
 */
export async function sendMessage(
  input: SendMessageInput
): Promise<ActionResult<Message>> {
  const parsed = sendMessageSchema.safeParse(input);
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

  if (parsed.data.conversationId === user.id) {
    return {
      success: false,
      error: "Vous ne pouvez pas vous envoyer un message a vous-meme.",
    };
  }

  // Anti-abus : 30 messages par 5 minutes et par expéditeur.
  if (!(await rateLimit("message", 30, 300_000, user.id))) {
    return { success: false, error: TOO_MANY };
  }

  // Une conversation ne peut citer qu'une annonce que l'expéditeur a le droit
  // de voir (publique, la sienne, ou une annonce à laquelle il est lié) : sinon
  // son titre s'afficherait dans la messagerie.
  if (parsed.data.propertyId) {
    const { data: prop } = await supabase
      .from("properties")
      .select("id, status, approved_at, owner_id")
      .eq("id", parsed.data.propertyId)
      .maybeSingle();
    const p = prop as { id: string; status: string; approved_at: string | null; owner_id: string } | null;
    const allowed =
      p &&
      (await canViewListing(
        { id: p.id, status: p.status, approvedAt: p.approved_at, ownerId: p.owner_id },
        { id: user.id },
      ));
    if (!allowed) return { success: false, error: "Annonce introuvable." };
  }

  const insert = {
    sender_id: user.id,
    recipient_id: parsed.data.conversationId,
    property_id: parsed.data.propertyId ?? null,
    content: parsed.data.content,
    is_read: false,
  };

  const { data, error } = await supabase
    .from("messages")
    .insert(insert)
    .select()
    .single();

  if (error || !data) {
    return { success: false, error: "Impossible d'envoyer le message." };
  }

  // Le message est enregistré : on prévient le destinataire (jamais
  // l'expéditeur). Un seul e-mail par conversation toutes les 15 minutes,
  // pour ne pas en envoyer un à chaque message d'un échange en cours.
  const senderName = await displayName(user.id);
  await notifyUser({
    userId: parsed.data.conversationId,
    actorId: user.id,
    type: "message_received",
    title: `Nouveau message de ${senderName}`,
    body: parsed.data.content.slice(0, 120),
    link: `/messages/${user.id}`,
    eventRef: `message:${(data as { id?: string }).id ?? "?"}`,
    email: {
      subject: `Nouveau message de ${senderName} sur Kaabo`,
      paragraphs: [
        `${senderName} vous a écrit sur Kaabo.`,
        "Pour votre sécurité, lisez et répondez depuis la messagerie Kaabo, et ne versez jamais d'argent avant d'avoir visité le logement.",
      ],
      buttonLabel: "Lire le message",
    },
    emailThrottleSeconds: 900,
    emailThrottleKey: `conversation:${user.id}`,
  });

  revalidatePath("/messages");
  revalidatePath(`/messages/${parsed.data.conversationId}`);
  return { success: true, data: data as unknown as Message };
}

// ---------------------------------------------------------------------------
// markConversationRead
// ---------------------------------------------------------------------------

/**
 * Marque tous les messages d'une conversation comme lus pour l'utilisateur
 * courant (cote recipient).
 */
export async function markConversationRead(
  conversationId: string
): Promise<ActionResult> {
  const supabase = await getLooseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { success: false, error: "Vous devez etre connecte." };
  }

  const { error } = await supabase
    .from("messages")
    .update({ is_read: true })
    .eq("recipient_id", user.id)
    .eq("sender_id", conversationId)
    .eq("is_read", false);

  if (error) {
    return {
      success: false,
      error: "Impossible de marquer les messages comme lus.",
    };
  }

  revalidatePath("/messages");
  revalidatePath(`/messages/${conversationId}`);
  return { success: true };
}

// ---------------------------------------------------------------------------
// startConversation
// ---------------------------------------------------------------------------

interface StartConversationInput {
  recipientId: string;
  propertyId?: string;
  content: string;
}

/**
 * Demarre une nouvelle conversation avec un utilisateur, optionnellement
 * dans le contexte d'une annonce. Cree le premier message.
 */
export async function startConversation(
  input: StartConversationInput
): Promise<ActionResult<Message>> {
  const parsed = startConversationSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Donnees invalides.",
    };
  }

  return sendMessage({
    conversationId: parsed.data.recipientId,
    content: parsed.data.content,
    propertyId: parsed.data.propertyId,
  });
}

// ---------------------------------------------------------------------------
// sendMessageTo (alias semantique : recipientId au lieu de conversationId)
// ---------------------------------------------------------------------------

interface SendMessageToInput {
  recipientId: string;
  content: string;
  propertyId?: string;
}

/**
 * Variante a la signature plus naturelle pour les composants client
 * (`{ recipientId, content, propertyId? }`). Delegue a `sendMessage`.
 */
export async function sendMessageTo(
  input: SendMessageToInput,
): Promise<ActionResult<Message>> {
  return sendMessage({
    conversationId: input.recipientId,
    content: input.content,
    propertyId: input.propertyId,
  });
}
