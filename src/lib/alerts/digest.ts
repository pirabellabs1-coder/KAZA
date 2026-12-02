import "server-only";

import { getPool } from "@/lib/db/pool";
import { PUBLIC_LISTING_SQL } from "@/lib/listings/visibility";
import { buildEmail } from "@/lib/notifications/email-template";
import { sendEmail } from "@/lib/notifications/resend";
import { searchPublicPropertyIds } from "@/lib/queries/property-search";
import { alertsUnsubscribeConfigured, unsubscribeLinks } from "@/lib/alerts/unsubscribe";
import { criteriaUrl, parseCriteria } from "@/lib/search/criteria";
import { filtersFromParsed } from "@/lib/search/filters";

// =============================================================================
// Alertes de recherche : tâche quotidienne (Lot 2, C2) — /api/cron/search-alerts
//
// 1. Pour chaque alerte, cherche les annonces PUBLIQUES (règle C0) validées
//    depuis la fin de la fenêtre précédente, avec exactement la requête de la
//    page de recherche (buildWhere) — aucune seconde logique de filtre.
// 2. Enregistre les correspondances (sans doublon), puis avance la fenêtre.
// 3. Par utilisateur : une notification interne et au plus un e-mail par jour
//    regroupant ses correspondances non envoyées (20 annonces listées au plus).
//    Avant l'envoi, chaque annonce est revérifiée (toujours publique).
// 4. `digest_sent_at` est posé dès que l'e-mail est parti (avant la
//    notification interne) : un incident ensuite ne le renvoie jamais. Un
//    échec d'envoi garde les correspondances pour la prochaine exécution ; au
//    5e essai, l'utilisateur est prévenu par la notification interne seule.
// 5. Alerte jamais traitée (créée avant C2) : la fenêtre démarre au premier
//    passage, aucun historique n'est envoyé. Un verrou empêche deux exécutions
//    simultanées.
// E-mail : titre, quartier, ville, prix et lien vers la fiche publique ; jamais
// d'adresse exacte ni de coordonnées.
// =============================================================================

const SITE = (process.env.NEXT_PUBLIC_SITE_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? "https://immo-kaabo.com").replace(/\/+$/, "");
const MAX_LISTED = 20;
const MAX_ATTEMPTS = 5;
/** Annonces retenues par alerte et par exécution (au-delà : journalisé). */
const MAX_MATCHES_PER_RUN = 200;
/** Marge avant « maintenant » pour fermer la fenêtre de recherche. */
const WINDOW_LAG_MS = 5 * 60 * 1000;
/** Verrou consultatif : une seule exécution à la fois. */
const RUN_LOCK_KEY = 820_002;
/** Un récapitulatif par utilisateur et par jour au plus (marge pour l'horaire du cron). */
const DIGEST_GAP_HOURS = 20;

export interface SearchAlertsResult {
  alerts: number;
  matched: number;
  alertErrors: number;
  users: number;
  emailsSent: number;
  emailsFailed: number;
  inAppOnly: number;
  skippedNotPublic: number;
  deferred: number;
  digestErrors: number;
  /** Une autre exécution était en cours : rien n'a été fait. */
  skippedLocked: boolean;
  durationMs: number;
}

interface AlertRow {
  id: string;
  criteria: unknown;
  last_notified_at: Date | null;
  created_at: Date;
}

interface PendingRow {
  saved_search_id: string;
  property_id: string;
  attempts: number;
  user_id: string;
  criteria: unknown;
  label: string;
  title: string;
  city: string | null;
  neighborhood: string | null;
  price: string;
  listing_type: string | null;
  still_public: boolean;
}

function esc(v: string): string {
  return v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function price(row: PendingRow): string {
  const n = Math.round(Number(row.price)).toLocaleString("fr-FR").replace(/ | /g, " ");
  return row.listing_type === "SALE" ? `${n} FCFA` : `${n} FCFA / mois`;
}

function listingsHtml(rows: PendingRow[], total: number): string {
  const items = rows
    .map((r) => {
      const place = [r.neighborhood, r.city].filter(Boolean).join(", ");
      return `<tr><td style="padding:10px 0;border-top:1px solid #E5E7EB;font-family:Arial,Helvetica,sans-serif;">
        <a href="${SITE}/properties/${r.property_id}" style="font-size:15px;font-weight:bold;color:#1A3A52;text-decoration:none;">${esc(r.title)}</a>
        <div style="font-size:13px;color:#6B7280;margin-top:2px;">${esc(place || "Localisation sur la fiche")} · ${esc(price(r))}</div>
      </td></tr>`;
    })
    .join("");
  const more =
    total > rows.length
      ? `<p style="font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#6B7280;">Et ${total - rows.length} autre(s) annonce(s) sur Kaabo.</p>`
      : "";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 16px;">${items}</table>${more}`;
}

/**
 * Étape 1-2 : nouvelles correspondances de chaque alerte. La fenêtre se ferme
 * quelques minutes avant « maintenant » : une validation en cours d'écriture
 * (date déjà fixée, pas encore enregistrée) tombe ainsi dans la fenêtre suivante.
 */
async function collectMatches(now: Date, result: SearchAlertsResult): Promise<void> {
  const pool = getPool();
  const windowEnd = new Date(now.getTime() - WINDOW_LAG_MS);
  const { rows: alerts } = await pool.query<AlertRow>(
    `SELECT id, criteria, last_notified_at, created_at FROM public.saved_searches WHERE is_alert = TRUE`,
  );
  result.alerts = alerts.length;
  for (const alert of alerts) {
    try {
      // Alerte créée avant C2 (jamais traitée) : aucun historique n'est envoyé,
      // la fenêtre démarre maintenant.
      if (!alert.last_notified_at) {
        await pool.query(`UPDATE public.saved_searches SET last_notified_at = $2 WHERE id = $1`, [alert.id, windowEnd]);
        continue;
      }
      if (alert.last_notified_at >= windowEnd) continue;
      const parsed = parseCriteria(alert.criteria);
      if (parsed.invalid.price || parsed.invalid.surface) continue;
      const ids = await searchPublicPropertyIds(
        { ...filtersFromParsed(parsed), approvedAfter: alert.last_notified_at, approvedUntil: windowEnd },
        MAX_MATCHES_PER_RUN,
      );
      if (ids.length >= MAX_MATCHES_PER_RUN) {
        console.warn("[alerts] plafond atteint", alert.id, MAX_MATCHES_PER_RUN);
      }
      if (ids.length > 0) {
        const ins = await pool.query(
          `INSERT INTO public.saved_search_matches (saved_search_id, property_id)
           SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING`,
          [alert.id, ids],
        );
        result.matched += ins.rowCount ?? 0;
      }
      // Fenêtre avancée seulement après succès : une panne ne perd aucune annonce.
      await pool.query(`UPDATE public.saved_searches SET last_notified_at = $2 WHERE id = $1`, [alert.id, windowEnd]);
    } catch (err) {
      result.alertErrors += 1;
      console.error("[alerts] recherche", alert.id, err instanceof Error ? err.message : err);
    }
  }
}

/** Étape 3-4 : récapitulatif par utilisateur. */
async function sendDigests(now: Date, result: SearchAlertsResult): Promise<void> {
  const pool = getPool();

  // Alerte désactivée entre-temps : ses correspondances en attente sont abandonnées
  // (une réactivation ouvre une nouvelle fenêtre, sans renvoyer d'anciennes annonces).
  await pool.query(
    `DELETE FROM public.saved_search_matches m USING public.saved_searches s
      WHERE s.id = m.saved_search_id AND s.is_alert = FALSE AND m.digest_sent_at IS NULL`,
  );

  const { rows } = await pool.query<PendingRow>(
    `SELECT m.saved_search_id, m.property_id, m.attempts, s.user_id, s.criteria, s.label,
            p.title, p.city, p.neighborhood, p.price::text AS price, p.listing_type::text AS listing_type,
            (${PUBLIC_LISTING_SQL}) AS still_public
       FROM public.saved_search_matches m
       JOIN public.saved_searches s ON s.id = m.saved_search_id AND s.is_alert = TRUE
       JOIN public.properties p ON p.id = m.property_id
      WHERE m.digest_sent_at IS NULL AND m.attempts < $1
      ORDER BY p.approved_at DESC NULLS LAST`,
    [MAX_ATTEMPTS],
  );

  // Annonce retirée entre-temps : jamais envoyée.
  const gone = rows.filter((r) => !r.still_public);
  for (const r of gone) {
    await pool.query(
      `UPDATE public.saved_search_matches SET digest_sent_at = $3, last_error = 'annonce non publique'
        WHERE saved_search_id = $1 AND property_id = $2`,
      [r.saved_search_id, r.property_id, now],
    );
  }
  result.skippedNotPublic = gone.length;

  const byUser = new Map<string, PendingRow[]>();
  for (const r of rows.filter((x) => x.still_public)) {
    const list = byUser.get(r.user_id) ?? [];
    list.push(r);
    byUser.set(r.user_id, list);
  }
  result.users = byUser.size;

  for (const [userId, matches] of byUser) {
    const pairs = matches.map((m) => `${m.saved_search_id}:${m.property_id}`);
    const markSent = (note: string | null) =>
      pool.query(
        `UPDATE public.saved_search_matches m SET digest_sent_at = $2, last_error = $3
           FROM unnest($1::text[]) AS k(pair)
          WHERE m.saved_search_id::text || ':' || m.property_id::text = k.pair`,
        [pairs, now, note],
      );
    const markFailed = (error: string) =>
      pool.query(
        `UPDATE public.saved_search_matches m SET attempts = attempts + 1, last_error = $2
           FROM unnest($1::text[]) AS k(pair)
          WHERE m.saved_search_id::text || ':' || m.property_id::text = k.pair`,
        [pairs, error.slice(0, 300)],
      );
    // Une fois l'e-mail parti (ou le récapitulatif marqué), rien ne doit le renvoyer.
    let delivered = false;
    try {
      const { rows: recent } = await pool.query<{ n: string }>(
        `SELECT count(*) AS n FROM public.saved_search_matches m
           JOIN public.saved_searches s ON s.id = m.saved_search_id
          WHERE s.user_id = $1 AND m.digest_sent_at IS NOT NULL
            AND m.last_error IS DISTINCT FROM 'annonce non publique'
            AND m.digest_sent_at > $2::timestamptz - ($3::int * INTERVAL '1 hour')`,
        [userId, now, DIGEST_GAP_HOURS],
      );
      if (Number(recent[0]?.n ?? 0) > 0) {
        result.deferred += 1;
        continue;
      }

      const { rows: users } = await pool.query<{ email: string | null; first_name: string | null; prefs: Record<string, { email?: boolean }> | null }>(
        `SELECT email, first_name, notification_prefs AS prefs FROM public.users WHERE id = $1`,
        [userId],
      );
      const user = users[0];
      const unique = [...new Map(matches.map((m) => [m.property_id, m])).values()];
      const alertIds = [...new Set(matches.map((m) => m.saved_search_id))];
      const link = alertIds.length === 1 ? criteriaUrl(matches[0].criteria) : "/search";
      const count = unique.length;
      const title = count > 1 ? `${count} nouvelles annonces pour vos alertes` : "1 nouvelle annonce pour vos alertes";
      const lastTry = matches.some((m) => m.attempts + 1 >= MAX_ATTEMPTS);

      const emailWanted =
        Boolean(user?.email) && user?.prefs?.alerts?.email !== false && alertsUnsubscribeConfigured();

      let note: string | null = null;
      if (emailWanted) {
        const links = unsubscribeLinks(userId)!;
        const html = buildEmail({
          preheader: title,
          heading: title,
          intro: `Bonjour${user?.first_name ? ` ${user.first_name}` : ""}, voici les annonces mises en ligne depuis votre dernier récapitulatif.`,
          rawHtml:
            listingsHtml(unique.slice(0, MAX_LISTED), count) +
            `<p style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#6B7280;margin-top:16px;">Vous recevez cet e-mail car vous avez créé une alerte de recherche sur Kaabo. <a href="${esc(links.page)}" style="color:#1976D2;">Ne plus recevoir ces alertes</a></p>`,
          button: { label: "Voir les annonces", url: `${SITE}${link}` },
        });
        const sent = await sendEmail(user!.email!, `Kaabo · ${title}`, html, {
          headers: {
            "List-Unsubscribe": `<${links.oneClick}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
        });
        if (sent.success) {
          delivered = true;
          // Marqué envoyé AVANT la notification : un échec ensuite ne renvoie pas l'e-mail.
          await markSent(null);
          result.emailsSent += 1;
        } else {
          result.emailsFailed += 1;
          if (!lastTry) {
            await markFailed(sent.error ?? "échec e-mail");
            continue;
          }
          // Dernier essai : l'utilisateur est au moins prévenu sur le site.
          note = "e-mail en échec, notification interne seule";
        }
      }
      if (!delivered) {
        if (!emailWanted) result.inAppOnly += 1;
        await markSent(note);
        delivered = true;
      }

      // Notification interne, une seule fois par récapitulatif (après le marquage).
      try {
        await pool.query(
          `INSERT INTO public.notifications (user_id, type, title, body, link, metadata)
           VALUES ($1, 'system'::notification_type, $2, $3, $4, $5::jsonb)`,
          [
            userId,
            title,
            unique
              .slice(0, 3)
              .map((m) => m.title)
              .join(" · ")
              .slice(0, 280),
            link,
            JSON.stringify({ kind: "search_alert", count, alerts: alertIds }),
          ],
        );
      } catch (err) {
        console.error("[alerts] notification interne", userId, err instanceof Error ? err.message : err);
      }
    } catch (err) {
      result.digestErrors += 1;
      console.error("[alerts] récapitulatif", userId, err instanceof Error ? err.message : err);
      if (!delivered) await markFailed("erreur interne").catch(() => {});
    }
  }
}

export async function runSearchAlerts(now: Date = new Date()): Promise<SearchAlertsResult> {
  const started = Date.now();
  const result: SearchAlertsResult = {
    alerts: 0,
    matched: 0,
    alertErrors: 0,
    users: 0,
    emailsSent: 0,
    emailsFailed: 0,
    inAppOnly: 0,
    skippedNotPublic: 0,
    deferred: 0,
    digestErrors: 0,
    skippedLocked: false,
    durationMs: 0,
  };
  // Une seule exécution à la fois (cron + appel manuel) : sinon, sortie immédiate.
  const lock = await getPool().connect();
  try {
    const { rows } = await lock.query<{ ok: boolean }>(`SELECT pg_try_advisory_lock($1) AS ok`, [RUN_LOCK_KEY]);
    if (!rows[0]?.ok) {
      result.skippedLocked = true;
      return result;
    }
    try {
      await collectMatches(now, result);
      await sendDigests(now, result);
    } finally {
      await lock.query(`SELECT pg_advisory_unlock($1)`, [RUN_LOCK_KEY]);
    }
  } finally {
    lock.release();
  }
  result.durationMs = Date.now() - started;
  // Journal d'exécution (volumes seulement : aucune donnée personnelle).
  console.info("[alerts] exécution", JSON.stringify(result));
  return result;
}
