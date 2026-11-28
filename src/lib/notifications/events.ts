import "server-only";

import { createAdminClient } from "@/lib/db/admin";
import { getPool } from "@/lib/db/pool";

import { buildEmail, type EmailRow } from "./email-template";
import { sendPushBatch } from "./fcm";
import { sendEmail } from "./resend";

// =============================================================================
// Notifications d'événements métier (messages, visites, annonces).
//
// Un événement = UNE notification logique, livrée sur trois canaux séparés :
//   1. interne (cloche du site)  — toujours, écrite avec le client admin car
//      la table `notifications` n'accepte aucune insertion côté utilisateur ;
//   2. e-mail (Resend)           — si l'adresse existe ; sans clé Resend,
//      l'envoi est seulement journalisé ;
//   3. push (FCM)                — si l'utilisateur a enregistré un appareil.
//
// Une panne d'un canal n'empêche ni les autres ni l'action d'origine : cette
// fonction ne lève jamais d'exception. Chaque échec est journalisé avec la
// référence de l'événement.
//
// Module serveur uniquement : ce n'est PAS une server action (un navigateur
// ne peut pas l'appeler pour écrire une notification chez quelqu'un d'autre).
// =============================================================================

const APP_URL = (process.env.NEXT_PUBLIC_SITE_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? "https://immo-kaabo.com").replace(/\/+$/, "");

export type InAppType =
  | "visit_request"
  | "visit_accepted"
  | "visit_rejected"
  | "message_received"
  | "property_approved"
  | "property_rejected"
  | "property_suspended"
  | "review_received"
  | "system";

export interface NotifyInput {
  /** Destinataire. */
  userId: string;
  /** Auteur de l'action : s'il est aussi le destinataire, rien n'est envoyé. */
  actorId?: string;
  type: InAppType;
  title: string;
  body: string;
  /** Lien interne (commence par « / ») : la page vérifie elle-même les droits d'accès. */
  link: string;
  /** Référence de l'événement d'origine, pour le suivi (ex. « visit:<id> »). */
  eventRef: string;
  email?: {
    subject: string;
    paragraphs: string[];
    rows?: EmailRow[];
    buttonLabel: string;
  } | false;
  /**
   * Fenêtre anti-rafale pour l'e-mail (secondes) : un seul e-mail par
   * destinataire et par `emailThrottleKey` dans cet intervalle. La
   * notification interne, elle, est toujours créée.
   */
  emailThrottleSeconds?: number;
  emailThrottleKey?: string;
}

export interface NotifyOutcome {
  inApp: "sent" | "failed" | "skipped";
  email: "sent" | "logged" | "failed" | "skipped" | "throttled";
  push: "sent" | "failed" | "skipped";
}

const lastEmailAt = new Map<string, number>();

function throttled(key: string, seconds: number): boolean {
  const now = Date.now();
  const last = lastEmailAt.get(key);
  if (last && now - last < seconds * 1000) return true;
  lastEmailAt.set(key, now);
  if (lastEmailAt.size > 5000) {
    for (const [k, t] of lastEmailAt) if (now - t > 3_600_000) lastEmailAt.delete(k);
  }
  return false;
}

export async function notifyUser(input: NotifyInput): Promise<NotifyOutcome> {
  const outcome: NotifyOutcome = { inApp: "skipped", email: "skipped", push: "skipped" };
  if (!input.userId || input.userId === input.actorId) return outcome;
  const link = input.link.startsWith("/") ? input.link : "/notifications";

  // 1. Notification interne ---------------------------------------------------
  try {
    await getPool().query(
      `INSERT INTO public.notifications (user_id, type, title, body, link, metadata)
       VALUES ($1, $2::notification_type, $3, $4, $5, $6::jsonb)`,
      [input.userId, input.type, input.title, input.body, link, JSON.stringify({ event: input.eventRef })],
    );
    outcome.inApp = "sent";
  } catch (err) {
    outcome.inApp = "failed";
    console.error("[notify] interne", input.eventRef, err instanceof Error ? err.message : err);
  }

  // Destinataire (e-mail, appareils) -----------------------------------------
  let email: string | null = null;
  let firstName = "";
  let tokens: string[] = [];
  try {
    const admin = createAdminClient();
    const { data: user } = await admin
      .from("users")
      .select("email, first_name")
      .eq("id", input.userId)
      .maybeSingle();
    email = (user as { email?: string | null } | null)?.email ?? null;
    firstName = (user as { first_name?: string | null } | null)?.first_name ?? "";
    const { data: rows } = await admin
      .from("user_push_tokens")
      .select("token")
      .eq("user_id", input.userId)
      .eq("enabled", true);
    tokens = ((rows ?? []) as { token?: string }[])
      .map((r) => r.token)
      .filter((t): t is string => typeof t === "string" && t.length > 0);
  } catch (err) {
    console.error("[notify] destinataire", input.eventRef, err instanceof Error ? err.message : err);
  }

  // 2. E-mail -----------------------------------------------------------------
  if (input.email && email) {
    const key = `${input.userId}:${input.emailThrottleKey ?? input.eventRef}`;
    if (input.emailThrottleSeconds && throttled(key, input.emailThrottleSeconds)) {
      outcome.email = "throttled";
    } else {
      try {
        const html = buildEmail({
          preheader: input.body,
          heading: input.title,
          intro: firstName ? `Bonjour ${firstName},` : "Bonjour,",
          paragraphs: input.email.paragraphs,
          rows: input.email.rows,
          button: { label: input.email.buttonLabel, url: `${APP_URL}${link}`, color: "navy" },
          outro: "L'équipe Kaabo",
        });
        const res = await sendEmail(email, input.email.subject, html);
        outcome.email = res.success ? (process.env.RESEND_API_KEY ? "sent" : "logged") : "failed";
        if (!res.success) console.error("[notify] e-mail", input.eventRef, res.error);
      } catch (err) {
        outcome.email = "failed";
        console.error("[notify] e-mail", input.eventRef, err instanceof Error ? err.message : err);
      }
    }
  }

  // 3. Push -------------------------------------------------------------------
  if (tokens.length > 0) {
    try {
      await sendPushBatch(tokens, { title: input.title, body: input.body, link });
      outcome.push = "sent";
    } catch (err) {
      outcome.push = "failed";
      console.error("[notify] push", input.eventRef, err instanceof Error ? err.message : err);
    }
  }

  return outcome;
}

/** Nom affichable d'un utilisateur (prénom + initiale du nom). */
export async function displayName(userId: string, fallback = "Un utilisateur"): Promise<string> {
  try {
    const r = await getPool().query<{ first_name: string | null; last_name: string | null }>(
      `SELECT first_name, last_name FROM public.users WHERE id = $1`,
      [userId],
    );
    const u = r.rows[0];
    if (!u) return fallback;
    const last = u.last_name?.trim() ? ` ${u.last_name.trim().charAt(0).toUpperCase()}.` : "";
    return `${u.first_name?.trim() ?? ""}${last}`.trim() || fallback;
  } catch {
    return fallback;
  }
}
