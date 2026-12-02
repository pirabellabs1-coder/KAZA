"use server";

import { disableSearchAlerts } from "@/lib/alerts/preferences";
import { verifyUnsubscribeToken } from "@/lib/alerts/unsubscribe";

export interface UnsubscribeState {
  status: "idle" | "done" | "error";
  message?: string;
}

/** Confirmation explicite (bouton) : seule cette action désinscrit. */
export async function confirmUnsubscribe(_prev: UnsubscribeState, form: FormData): Promise<UnsubscribeState> {
  const u = form.get("u");
  const t = form.get("t");
  if (!verifyUnsubscribeToken(u, t)) {
    return { status: "error", message: "Ce lien n'est pas valide. Gérez vos alertes depuis vos préférences de notification." };
  }
  try {
    await disableSearchAlerts(String(u));
    return { status: "done" };
  } catch (err) {
    console.error("[alerts:unsubscribe]", err instanceof Error ? err.message : err);
    return { status: "error", message: "La désinscription n'a pas pu être enregistrée. Réessayez dans quelques instants." };
  }
}
