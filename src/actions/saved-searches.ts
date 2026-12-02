"use server";

// =============================================================================
// Kaabo — Recherches sauvegardées & alertes (Server Actions) — Lot 2, C2
//
// Les critères reçus sont relus par `parseSearchParams()` puis enregistrés sous
// forme canonique (src/lib/search/criteria.ts) avec leur empreinte : une même
// recherche n'existe qu'une fois par utilisateur (index unique, double clic
// compris). Une alerte = ligne avec is_alert = TRUE ; la tâche quotidienne
// /api/cron/search-alerts envoie le récapitulatif des nouvelles annonces.
// =============================================================================

import type { SupabaseClient } from "@/lib/db/types";

import { createClient } from "@/lib/db/server";
import {
  canonicalCriteria,
  criteriaHash,
  criteriaLabel,
  criteriaUrl,
  parseCriteria,
} from "@/lib/search/criteria";
import { parseSearchParams, type RawSearchParams } from "@/lib/search/params";

import type { ActionResult } from "./notifications";

async function getLooseClient(): Promise<SupabaseClient> {
  return (await createClient()) as unknown as SupabaseClient;
}

export interface SavedSearchRow {
  id: string;
  label: string;
  /** Adresse de relance (/search?…). */
  url: string;
  isAlert: boolean;
  createdAt: string;
}

/** Accepte uniquement des chaînes (ou listes de chaînes) : aucune autre forme n'entre en base. */
function sanitize(input: unknown): RawSearchParams {
  const out: RawSearchParams = {};
  if (!input || typeof input !== "object") return out;
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (k.length > 32) continue;
    if (typeof v === "string") out[k] = v.slice(0, 200);
    else if (Array.isArray(v)) out[k] = v.filter((x): x is string => typeof x === "string").slice(0, 30).map((x) => x.slice(0, 200));
  }
  return out;
}

/**
 * Enregistre une recherche (is_alert = false) ou crée une alerte (is_alert =
 * true). Une recherche déjà enregistrée est réutilisée ; demander une alerte
 * sur une recherche existante l'active (jamais l'inverse).
 */
export async function saveSearch(
  // Venant du navigateur : forme quelconque, assainie avant lecture.
  query: object,
  isAlert: boolean,
): Promise<ActionResult<{ id: string }>> {
  const supabase = await getLooseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { success: false, error: "Connectez-vous pour utiliser cette fonctionnalité." };
  }

  const parsed = parseSearchParams(sanitize(query));
  if (parsed.invalid.price || parsed.invalid.surface) {
    return { success: false, error: "Corrigez d'abord les bornes de la recherche." };
  }
  const criteria = canonicalCriteria(parsed);
  const hash = criteriaHash(criteria);
  const now = new Date().toISOString();

  const findExisting = async () =>
    supabase
      .from("saved_searches")
      .select("id, is_alert")
      .eq("user_id", user.id)
      .eq("criteria_hash", hash)
      .maybeSingle();

  let { data: existing } = await findExisting();

  if (!existing) {
    const { data, error } = await supabase
      .from("saved_searches")
      .insert({
        user_id: user.id,
        label: criteriaLabel(parsed),
        criteria,
        criteria_hash: hash,
        is_alert: isAlert,
        frequency: "daily",
        // L'alerte porte sur les annonces mises en ligne APRÈS sa création.
        last_notified_at: isAlert ? now : null,
      })
      .select("id")
      .single();
    if (!error && data) return { success: true, data: { id: data.id as string } };
    // Double clic : l'autre requête a créé la ligne entre-temps (index unique).
    ({ data: existing } = await findExisting());
    if (!existing) {
      console.error("[saved-searches] saveSearch:", error?.message);
      return { success: false, error: "Impossible d'enregistrer pour le moment." };
    }
  }

  if (isAlert && !existing.is_alert) {
    const { error } = await supabase
      .from("saved_searches")
      .update({ is_alert: true, frequency: "daily", last_notified_at: now, updated_at: now })
      .eq("id", existing.id)
      .eq("user_id", user.id);
    if (error) {
      console.error("[saved-searches] activation alerte:", error.message);
      return { success: false, error: "Impossible d'activer l'alerte pour le moment." };
    }
  }
  return { success: true, data: { id: existing.id as string } };
}

/** Liste les recherches/alertes de l'utilisateur courant. */
export async function getMySavedSearches(): Promise<SavedSearchRow[]> {
  const supabase = await getLooseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return [];

  const { data, error } = await supabase
    .from("saved_searches")
    .select("id, label, criteria, criteria_hash, is_alert, created_at")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false });

  if (error) {
    console.error("[saved-searches] getMySavedSearches:", error.message);
    return [];
  }

  return (data ?? []).map((r) => ({
    id: r.id as string,
    // Anciennes lignes : libellé recalculé depuis les critères relus.
    label: r.criteria_hash ? ((r.label as string) ?? "Ma recherche") : criteriaLabel(parseCriteria(r.criteria)),
    url: criteriaUrl(r.criteria),
    isAlert: Boolean(r.is_alert),
    createdAt: r.created_at as string,
  }));
}

/**
 * Active ou désactive l'alerte d'une recherche enregistrée. Activer ouvre une
 * nouvelle fenêtre (seules les annonces mises en ligne ensuite sont envoyées).
 */
export async function setSavedSearchAlert(
  id: string,
  enabled: boolean,
): Promise<ActionResult<null>> {
  const supabase = await getLooseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "Non authentifié." };
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) {
    return { success: false, error: "Recherche introuvable." };
  }

  const now = new Date().toISOString();
  // Ne change que les lignes dont l'état diffère : réactiver une alerte déjà
  // active (onglet périmé) ne déplace pas sa fenêtre.
  const { data, error } = await supabase
    .from("saved_searches")
    .update(
      enabled
        ? { is_alert: true, frequency: "daily", last_notified_at: now, updated_at: now }
        : { is_alert: false, updated_at: now },
    )
    .eq("id", id)
    .eq("user_id", user.id)
    .eq("is_alert", !enabled)
    .select("id");

  if (error) return { success: false, error: "Modification impossible pour le moment." };
  if (data && data.length > 0) return { success: true, data: null };
  // Rien de changé : déjà dans l'état demandé, ou recherche d'un autre compte.
  const { data: own } = await supabase
    .from("saved_searches")
    .select("id")
    .eq("id", id)
    .eq("user_id", user.id)
    .maybeSingle();
  return own ? { success: true, data: null } : { success: false, error: "Recherche introuvable." };
}

/** Supprime une recherche/alerte. */
export async function deleteSavedSearch(
  id: string,
): Promise<ActionResult<null>> {
  const supabase = await getLooseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "Non authentifié." };

  const { error } = await supabase
    .from("saved_searches")
    .delete()
    .eq("id", id)
    .eq("user_id", user.id);

  if (error) {
    return { success: false, error: "Suppression impossible." };
  }
  return { success: true, data: null };
}
