import "server-only";

// =============================================================================
// Kaabo — Finance plateforme (admin) : lectures SEULES des tables réelles.
// -----------------------------------------------------------------------------
// Alimente /admin/finance et les compteurs de /admin/payments. Aucune écriture.
// Client « admin » (lecture hors RLS) comme `admin-payouts.ts` : certaines
// tables (`withdrawal_requests`, `property_offers`, `property_boosts`) n'ont pas
// de politique de lecture ADMIN. Les pages appelantes sont derrière le layout
// (admin) qui exige le rôle ADMIN, et `getPlatformFinance` revérifie ce rôle.
//
// Chaque source est lue isolément : si l'une échoue (ou atteint la limite de
// lignes), les autres restent affichées et la source est signalée dans
// `missingSources`.
//
// Les fonctions de lecture exportées utilisent le client service-role : ne les
// appeler que derrière `assertAdminViewer` (c'est le cas de `getPlatformFinance`
// et `getPlatformRevenue`) ou pour des données non sensibles (taux de commission).
//
// Non compté comme revenu, à trancher par le fondateur : les frais de retrait
// (`withdrawal_requests.fee_fcfa`, 1 %), qui peuvent couvrir le coût opérateur.
// =============================================================================

import { cache } from "react";

import type { SupabaseClient } from "@/lib/db/types";

import { getCurrentDisplayUser } from "@/lib/auth/current-user";
import { createAdminClient } from "@/lib/db/admin";
import {
  buildRevenueWaterfall,
  revenueByCountry,
  revenueLines,
  summarizeFinance,
  topRevenueSources,
  type CountryRevenue,
  type FinanceSources,
  type MoneyLine,
  type PlatformFinance,
  type RevenueSource,
  type WaterfallStep,
} from "@/lib/finance/platform-finance";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RENT_COMMISSION = 2; // % — même défaut que src/lib/escrow.ts
const DEFAULT_SALE_COMMISSION = 3; // % — même défaut que src/lib/offers/deposit.ts
const MAX_ROWS = 5000;

type Row = Record<string, unknown>;

export interface CommissionRates {
  rentPct: number;
  salePct: number;
}

export interface NamedRevenueSource extends RevenueSource {
  name: string;
}

export interface PlatformFinanceReport {
  since: string;
  until: string;
  summary: PlatformFinance;
  waterfall: WaterfallStep[];
  byCountry: CountryRevenue[];
  topSources: NamedRevenueSource[];
  rates: CommissionRates;
  /** Fonds actuellement retenus en séquestre (loyers + cautions). */
  escrowHeldFcfa: number;
  /** Sources qui n'ont pas pu être lues (affichage partiel). */
  missingSources: string[];
}

function db(): SupabaseClient {
  return createAdminClient() as unknown as SupabaseClient;
}

function pct(raw: unknown, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : fallback;
}

/** Taux de commission pilotés par `platform_settings.payments`. */
export async function getCommissionRates(client: SupabaseClient = db()): Promise<CommissionRates> {
  try {
    const { data } = await client
      .from("platform_settings")
      .select("value")
      .eq("key", "payments")
      .maybeSingle();
    const value = ((data as { value?: Row } | null)?.value ?? {}) as Row;
    return {
      rentPct: pct(value.commission, DEFAULT_RENT_COMMISSION),
      salePct: pct(value.saleCommission, DEFAULT_SALE_COMMISSION),
    };
  } catch {
    return { rentPct: DEFAULT_RENT_COMMISSION, salePct: DEFAULT_SALE_COMMISSION };
  }
}

/**
 * Montants des séquestres pas encore libérés (HELD, DISPUTED ;
 * PARTIALLY_RELEASED n'est produit par aucun code aujourd'hui). Les cautions
 * conservées après libération du 1er loyer ne sont pas incluses.
 */
export async function getEscrowHeldFcfa(client: SupabaseClient = db()): Promise<number | null> {
  try {
    const { data, error } = await client
      .from("escrow_payments")
      .select("amount_paid, status")
      .in("status", ["HELD", "PARTIALLY_RELEASED", "DISPUTED"])
      .limit(MAX_ROWS);
    if (error) throw new Error(error.message);
    return Math.round(
      ((data ?? []) as Row[]).reduce((s, r) => s + (Number(r.amount_paid) || 0), 0),
    );
  } catch (e) {
    console.error("[admin-finance] escrow held:", e instanceof Error ? e.message : e);
    return null;
  }
}

async function readLines(
  label: string,
  missing: string[],
  query: () => PromiseLike<{ data: unknown; error: { message: string } | null }>,
  map: (r: Row) => MoneyLine,
): Promise<MoneyLine[]> {
  try {
    const { data, error } = await query();
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as Row[];
    // Limite atteinte : le total serait sous-évalué, on le signale.
    if (rows.length >= MAX_ROWS) missing.push(`${label} (tronqué à ${MAX_ROWS} lignes)`);
    return rows.map(map);
  } catch (e) {
    console.error(`[admin-finance] ${label}:`, e instanceof Error ? e.message : e);
    missing.push(label);
    return [];
  }
}

const str = (v: unknown) => (v == null ? null : String(v));
const num = (v: unknown) => Number(v) || 0;

/** Lit toutes les sources de la fenêtre [since, now]. */
export async function loadFinanceSources(
  since: Date,
  client: SupabaseClient = db(),
): Promise<{ sources: FinanceSources; missing: string[] }> {
  const iso = since.toISOString();
  const missing: string[] = [];

  const [rentCommissions, saleCommissions, subscriptions, boosts, refunds, payouts, walletTopUps] =
    await Promise.all([
      // Commission retenue à la libération du séquestre (release_date = date de libération).
      readLines(
        "Commissions loyers",
        missing,
        () =>
          client
            .from("escrow_payments")
            .select("commission_fcfa, release_date, owner_id, status")
            .in("status", ["RELEASED", "PARTIALLY_RELEASED"])
            .gt("commission_fcfa", 0)
            .gte("release_date", iso)
            .limit(MAX_ROWS),
        (r) => ({ amount: num(r.commission_fcfa), date: str(r.release_date), userId: str(r.owner_id) }),
      ),
      // Commission de vente : acquise seulement à la conclusion (CLOSED) ; avant,
      // l'acompte est bloqué et rendu si la vente échoue. Kaabo ne garde que ce
      // qui a transité par la plateforme : min(commission, acompte).
      readLines(
        "Commissions ventes",
        missing,
        () =>
          client
            .from("property_offers")
            .select("commission_fcfa, deposit_fcfa, closed_at, buyer_id")
            .eq("status", "CLOSED")
            .gt("commission_fcfa", 0)
            .gte("closed_at", iso)
            .limit(MAX_ROWS),
        (r) => ({
          amount: Math.min(num(r.commission_fcfa), num(r.deposit_fcfa)),
          date: str(r.closed_at),
          userId: str(r.buyer_id),
        }),
      ),
      // Abonnements effectivement facturés (portefeuille ou Mobile Money).
      readLines(
        "Abonnements",
        missing,
        () =>
          client
            .from("subscription_billing_attempts")
            .select("amount_fcfa, attempted_at, user_id")
            .eq("status", "SUCCESS")
            .gte("attempted_at", iso)
            .limit(MAX_ROWS),
        (r) => ({ amount: num(r.amount_fcfa), date: str(r.attempted_at), userId: str(r.user_id) }),
      ),
      // Boosts payants, y compris annulés (le débit n'est pas remboursé).
      readLines(
        "Boosts",
        missing,
        () =>
          client
            .from("property_boosts")
            .select("amount, created_at, user_id")
            .gt("amount", 0)
            .gte("created_at", iso)
            .limit(MAX_ROWS),
        (r) => ({ amount: num(r.amount), date: str(r.created_at), userId: str(r.user_id) }),
      ),
      // Demandes de remboursement approuvées (montant demandé par l'utilisateur).
      readLines(
        "Remboursements",
        missing,
        () =>
          client
            .from("refund_requests")
            .select("amount, resolved_at, user_id")
            .eq("status", "APPROVED")
            .gte("resolved_at", iso)
            .limit(MAX_ROWS),
        (r) => ({ amount: num(r.amount), date: str(r.resolved_at), userId: str(r.user_id) }),
      ),
      // Reversements effectués (montant net versé).
      readLines(
        "Reversements",
        missing,
        () =>
          client
            .from("withdrawal_requests")
            .select("amount_fcfa, net_amount_fcfa, processed_at, user_id")
            .eq("status", "COMPLETED")
            .gte("processed_at", iso)
            .limit(MAX_ROWS),
        (r) => ({
          amount: num(r.net_amount_fcfa ?? r.amount_fcfa),
          date: str(r.processed_at),
          userId: str(r.user_id),
        }),
      ),
      // Recharges de portefeuille : argent des utilisateurs, affiché à part.
      // Fenêtrées sur la date de confirmation ; marge de 7 jours sur created_at
      // pour ne pas perdre une recharge créée avant la fenêtre et confirmée dedans.
      readLines(
        "Recharges portefeuille",
        missing,
        () =>
          client
            .from("payments")
            .select("amount, payment_date, created_at, user_id")
            .eq("purpose", "WALLET_TOPUP")
            .eq("status", "COMPLETED")
            .gte("created_at", new Date(since.getTime() - 7 * DAY_MS).toISOString())
            .limit(MAX_ROWS),
        (r) => ({
          amount: num(r.amount),
          date: str(r.payment_date ?? r.created_at),
          userId: str(r.user_id),
        }),
      ),
    ]);

  return {
    sources: { rentCommissions, saleCommissions, subscriptions, boosts, refunds, payouts, walletTopUps },
    missing,
  };
}

async function assertAdminViewer(): Promise<void> {
  // Double garde : la lecture se fait hors RLS, on revérifie le rôle ici.
  const viewer = await getCurrentDisplayUser();
  if (!viewer || viewer.role !== "ADMIN") {
    throw new Error("FORBIDDEN");
  }
}

/**
 * Revenu plateforme des `days` derniers jours (compteur du tableau de bord).
 * `null` si le lecteur n'est pas ADMIN ou si une source n'a pas pu être lue :
 * l'écran affiche alors « — » plutôt qu'un faux zéro. Mémoïsé par requête
 * (le layout admin et la page d'accueil l'appellent tous deux).
 */
export const getPlatformRevenue = cache(async (days: number = 30): Promise<number | null> => {
  try {
    const report = await getPlatformFinance(days);
    return report.missingSources.length > 0 ? null : report.summary.platformRevenueFcfa;
  } catch (e) {
    console.error("[admin-finance] platform revenue:", e instanceof Error ? e.message : e);
    return null;
  }
});

/**
 * Rapport financier complet sur les `days` derniers jours (défaut 30).
 * Mémoïsé par requête : layout, tableau de bord et pages finance partagent
 * un seul jeu de lectures.
 */
export const getPlatformFinance = cache(async (days: number = 30): Promise<PlatformFinanceReport> => {
  await assertAdminViewer();
  const client = db();
  const until = new Date();
  const since = new Date(until.getTime() - days * DAY_MS);

  const [{ sources, missing }, rates, escrowHeld] = await Promise.all([
    loadFinanceSources(since, client),
    getCommissionRates(client),
    getEscrowHeldFcfa(client),
  ]);
  if (escrowHeld === null) missing.push("Séquestre");

  const summary = summarizeFinance(sources, since, until);
  const lines = revenueLines(sources, since, until);

  // Pays et noms des utilisateurs à l'origine des revenus.
  const userIds = [...new Set(lines.map((l) => l.userId).filter((v): v is string => !!v))];
  const users = new Map<string, { name: string; country: string | null }>();
  if (userIds.length > 0) {
    try {
      const { data } = await client
        .from("users")
        .select("id, first_name, last_name, country")
        .in("id", userIds);
      for (const u of (data ?? []) as Row[]) {
        const name = `${u.first_name ?? ""} ${u.last_name ?? ""}`.trim();
        users.set(String(u.id), { name: name || "Utilisateur", country: str(u.country) });
      }
    } catch (e) {
      console.error("[admin-finance] users:", e instanceof Error ? e.message : e);
    }
  }

  return {
    since: since.toISOString(),
    until: until.toISOString(),
    summary,
    waterfall: buildRevenueWaterfall(summary),
    byCountry: revenueByCountry(lines, (id) => users.get(id)?.country),
    topSources: topRevenueSources(lines).map((s) => ({
      ...s,
      name: users.get(s.userId)?.name ?? "Utilisateur",
    })),
    rates,
    escrowHeldFcfa: escrowHeld ?? 0,
    missingSources: missing,
  };
});
