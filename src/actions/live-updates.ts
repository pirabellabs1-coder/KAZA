"use server";

/**
 * Mises à jour « en direct » par interrogation périodique (polling).
 *
 * Remplace les canaux Supabase Realtime (postgres_changes) : le navigateur
 * appelle ces actions toutes les quelques secondes. Les requêtes passent par
 * le client utilisateur → les policies RLS garantissent qu'on ne lit que ses
 * propres notifications et messages.
 */

import { z } from "zod";

import { createClient } from "@/lib/db/server";

/** Nombre de notifications non lues de l'utilisateur connecté (null si déconnecté). */
export async function getUnreadNotificationCount(): Promise<number | null> {
  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return null;

  const { count, error } = await db
    .from("notifications")
    .select("id", { count: "exact", head: true })
    .eq("user_id", user.id)
    .is("read_at", null);
  if (error) return null;
  return count ?? 0;
}

const newMessagesSchema = z.object({
  otherUserId: z.string().uuid(),
  propertyId: z.string().uuid().nullable(),
  since: z.string().datetime({ offset: true }),
});

export interface LiveMessage {
  id: string;
  content: string;
  senderId: string;
  createdAt: string;
}

/**
 * Messages reçus de `otherUserId` depuis `since` (ISO 8601), du plus ancien
 * au plus récent. Limité à 100 par appel.
 */
export async function getNewMessagesFrom(input: {
  otherUserId: string;
  propertyId: string | null;
  since: string;
}): Promise<LiveMessage[]> {
  const parsed = newMessagesSchema.safeParse(input);
  if (!parsed.success) return [];
  const { otherUserId, propertyId, since } = parsed.data;

  const db = await createClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return [];

  let query = db
    .from("messages")
    .select("id, content, sender_id, created_at")
    .eq("recipient_id", user.id)
    .eq("sender_id", otherUserId)
    .gt("created_at", since)
    .order("created_at", { ascending: true })
    .limit(100);
  if (propertyId) query = query.eq("property_id", propertyId);

  const { data, error } = await query;
  if (error || !data) return [];
  return (data as { id: string; content: string; sender_id: string; created_at: string }[]).map((m) => ({
    id: m.id,
    content: m.content,
    senderId: m.sender_id,
    createdAt: m.created_at,
  }));
}
