"use server";

// =============================================================================
// Kaabo - Notifications (Server Actions)
//
// Convention de retour : `{ success: true } | { success: false; error: string }`
// (Server Actions destinees a etre appelees depuis des composants client).
//
// La table `notifications` est livree par la migration 00004_notifications.sql :
// elle utilise `read_at: timestamptz` (NULL = non lue) et `metadata: jsonb`
// pour le payload structure.
// =============================================================================

import { revalidatePath } from "next/cache";
import type { SupabaseClient } from "@/lib/db/types";

import { createClient } from "@/lib/db/server";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ActionResult<T = undefined> =
  | { success: true; data?: T }
  | { success: false; error: string };

/** Categories de notification supportees par la plateforme (alignees sur l'ENUM). */
export type NotificationType =
  | "visit_request"
  | "visit_accepted"
  | "visit_rejected"
  | "message_received"
  | "payment_received"
  | "payment_failed"
  | "payment_due"
  | "property_approved"
  | "property_rejected"
  | "property_suspended"
  | "contract_ready"
  | "contract_signed"
  | "review_received"
  | "identity_approved"
  | "identity_rejected"
  | "system";

// ---------------------------------------------------------------------------
// Server Actions publiques
// ---------------------------------------------------------------------------

/** Marque une notification comme lue. */
export async function markNotificationRead(id: string): Promise<ActionResult> {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { success: false, error: "Vous devez etre connecte." };
  }

  const { error } = await supabase
    .from("notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("id", id)
    .eq("user_id", user.id);

  if (error) {
    return {
      success: false,
      error: "Impossible de marquer la notification comme lue.",
    };
  }

  revalidatePath("/notifications");
  revalidatePath("/dashboard");
  return { success: true };
}

/** Marque toutes les notifications de l'utilisateur courant comme lues. */
export async function markAllNotificationsRead(): Promise<ActionResult> {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { success: false, error: "Vous devez etre connecte." };
  }

  const { error } = await supabase
    .from("notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("user_id", user.id)
    .is("read_at", null);

  if (error) {
    return {
      success: false,
      error: "Impossible de mettre a jour les notifications.",
    };
  }

  revalidatePath("/notifications");
  revalidatePath("/dashboard");
  return { success: true };
}

export interface BellNotification {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  isRead: boolean;
  createdAt: string;
}

/**
 * Récupère les notifications récentes + le compte non-lues pour la cloche.
 * Appelable depuis un composant client (dropdown header).
 */
export async function getMyNotificationsForBell(
  limit = 8,
): Promise<{ notifications: BellNotification[]; unreadCount: number }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { notifications: [], unreadCount: 0 };

  const [listRes, countRes] = await Promise.all([
    supabase
      .from("notifications")
      .select("id, type, title, body, link, read_at, created_at")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(limit),
    supabase
      .from("notifications")
      .select("id", { count: "exact", head: true })
      .eq("user_id", user.id)
      .is("read_at", null),
  ]);

  const notifications: BellNotification[] = (listRes.data ?? []).map((n) => ({
    id: n.id as string,
    type: n.type as string,
    title: n.title as string,
    body: (n.body as string | null) ?? null,
    link: (n.link as string | null) ?? null,
    isRead: (n.read_at as string | null) !== null,
    createdAt: n.created_at as string,
  }));

  return { notifications, unreadCount: countRes.count ?? 0 };
}

/** Supprime une notification appartenant a l'utilisateur courant. */
export async function deleteNotification(id: string): Promise<ActionResult> {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { success: false, error: "Vous devez etre connecte." };
  }

  const { error } = await supabase
    .from("notifications")
    .delete()
    .eq("id", id)
    .eq("user_id", user.id);

  if (error) {
    return {
      success: false,
      error: "Impossible de supprimer la notification.",
    };
  }

  revalidatePath("/notifications");
  revalidatePath("/dashboard");
  return { success: true };
}
