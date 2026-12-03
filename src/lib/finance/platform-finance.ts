// =============================================================================
// Kaabo — Finance plateforme : calculs purs (aucun accès base)
// -----------------------------------------------------------------------------
// Règle de base : seul ce que Kaabo GARDE est un revenu.
//   - commission retenue à la libération d'un séquestre de loyer
//     (`escrow_payments.commission_fcfa`, migrations 00061 / 00070) ;
//   - commission retenue sur l'acompte d'une vente conclue (CLOSED)
//     (`property_offers.commission_fcfa`, migration 00066) ;
//   - abonnements encaissés (`subscription_billing_attempts` SUCCESS, qu'ils
//     soient payés au portefeuille ou par Mobile Money) ;
//   - boosts d'annonce (`property_boosts.amount`, même annulés : non remboursés).
// Une recharge de portefeuille (`payments.purpose = 'WALLET_TOPUP'`), un loyer
// encore en séquestre ou une quote-part de frais partagés restent l'argent des
// utilisateurs : ils sont affichés à part, jamais additionnés au revenu.
// =============================================================================

/** Valeurs connues de `payments.purpose` (migration 00041 + code applicatif). */
export const PAYMENT_PURPOSE_LABELS: Record<string, string> = {
  RENT: "Loyer",
  SUBSCRIPTION: "Abonnement",
  BOOST: "Boost annonce",
  WALLET_TOPUP: "Recharge portefeuille",
  EXPENSE_SHARE: "Frais partagés",
  SALE_DEPOSIT: "Acompte de vente",
  PAYMENT_TEST: "Paiement test",
};

export function paymentPurposeLabel(purpose: string | null | undefined): string {
  const key = (purpose ?? "RENT").toUpperCase();
  return PAYMENT_PURPOSE_LABELS[key] ?? key;
}

export interface PaymentCommissionInput {
  /** `payments.purpose` en majuscules. */
  purpose: string;
  /** `payments.status` brut (PENDING, PROCESSING, COMPLETED, FAILED, REFUNDED). */
  dbStatus: string;
  amount: number;
  rates: { rentPct: number; salePct: number };
  /** Séquestre de la location (loyers uniquement). */
  escrow?: { status: string; commissionFcfa: number } | null;
}

export interface PaymentCommission {
  /** Part revenue Kaabo ; `null` = pas encore connue (séquestre, vente). */
  commissionFcfa: number | null;
  commissionNote: string;
}

const NOT_REVENUE: Record<string, string> = {
  WALLET_TOPUP: "Aucune — argent de l'utilisateur, crédité sur son portefeuille",
  EXPENSE_SHARE: "Aucune — quote-part reversée aux colocataires",
  PAYMENT_TEST: "Aucune — paiement test",
};

/**
 * Part revenue Kaabo d'un paiement, selon son objet et son statut réel.
 * Cycle d'un loyer : PROCESSING tant qu'il est en séquestre, COMPLETED à la
 * libération — moment où la commission est retenue (src/lib/escrow.ts).
 */
export function commissionFor(input: PaymentCommissionInput): PaymentCommission {
  const { purpose, dbStatus, amount, rates, escrow } = input;
  const status = dbStatus.toUpperCase();

  if (NOT_REVENUE[purpose]) {
    return { commissionFcfa: 0, commissionNote: NOT_REVENUE[purpose] };
  }
  if (status === "REFUNDED") {
    return { commissionFcfa: 0, commissionNote: "Aucune — paiement remboursé" };
  }
  if (status === "FAILED") {
    return { commissionFcfa: 0, commissionNote: "Aucune — paiement échoué" };
  }

  if (purpose === "RENT") {
    if (status === "PROCESSING") {
      return {
        commissionFcfa: null,
        commissionNote: `En séquestre — ${rates.rentPct} % du loyer retenus à la libération`,
      };
    }
    if (status === "COMPLETED") {
      if (escrow && escrow.status === "RELEASED" && escrow.commissionFcfa > 0) {
        return {
          commissionFcfa: escrow.commissionFcfa,
          commissionNote: "Retenue à la libération du séquestre de cette location",
        };
      }
      return {
        commissionFcfa: null,
        commissionNote: `${rates.rentPct} % du loyer, retenus à la libération du séquestre`,
      };
    }
    return { commissionFcfa: 0, commissionNote: "Aucune — paiement non confirmé" };
  }

  if (status !== "COMPLETED") {
    return { commissionFcfa: 0, commissionNote: "Aucune — paiement non confirmé" };
  }
  if (purpose === "SUBSCRIPTION" || purpose === "BOOST") {
    return { commissionFcfa: amount, commissionNote: "Revenu Kaabo (100 %)" };
  }
  if (purpose === "SALE_DEPOSIT") {
    return {
      commissionFcfa: null,
      commissionNote: `${rates.salePct} % du prix, retenus sur l'acompte si la vente est conclue`,
    };
  }
  return { commissionFcfa: null, commissionNote: "Objet inconnu — part non déterminée" };
}

/** Une ligne d'argent datée (montant en FCFA). */
export interface MoneyLine {
  amount: number;
  /** Date ISO de l'encaissement / de l'événement ; `null` = ignorée. */
  date: string | null;
  /** Utilisateur à l'origine (payeur, ou bailleur pour une commission). */
  userId?: string | null;
}

export type RevenueKind = "RENT_COMMISSION" | "SALE_COMMISSION" | "SUBSCRIPTION" | "BOOST";

export const REVENUE_KIND_LABELS: Record<RevenueKind, string> = {
  RENT_COMMISSION: "Commission loyer",
  SALE_COMMISSION: "Commission vente",
  SUBSCRIPTION: "Abonnement",
  BOOST: "Boost annonce",
};

export interface FinanceSources {
  rentCommissions: MoneyLine[];
  saleCommissions: MoneyLine[];
  subscriptions: MoneyLine[];
  boosts: MoneyLine[];
  /** Demandes de remboursement approuvées (montant demandé). */
  refunds: MoneyLine[];
  /** Reversements effectués (`withdrawal_requests` COMPLETED, montant net). */
  payouts: MoneyLine[];
  /** Recharges de portefeuille confirmées — argent des utilisateurs. */
  walletTopUps: MoneyLine[];
}

export interface PlatformFinance {
  rentCommissionsFcfa: number;
  saleCommissionsFcfa: number;
  commissionsFcfa: number;
  subscriptionsFcfa: number;
  boostsFcfa: number;
  /** Revenu plateforme = commissions + abonnements + boosts. */
  platformRevenueFcfa: number;
  refundsFcfa: number;
  payoutsFcfa: number;
  walletTopUpsFcfa: number;
  walletTopUpsCount: number;
  /** TVA comprise dans le revenu, estimée à 18 % (montants encaissés TTC). */
  vatIncludedFcfa: number;
}

export const VAT_RATE = 0.18;

function toAmount(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** Garde les lignes dont la date tombe dans [since, until] et le montant > 0. */
export function inWindow(lines: MoneyLine[], since: Date, until: Date): MoneyLine[] {
  const from = since.getTime();
  const to = until.getTime();
  return lines.filter((l) => {
    if (!l.date) return false;
    const t = new Date(l.date).getTime();
    return Number.isFinite(t) && t >= from && t <= to && toAmount(l.amount) > 0;
  });
}

function sum(lines: MoneyLine[]): number {
  return Math.round(lines.reduce((s, l) => s + toAmount(l.amount), 0));
}

export function summarizeFinance(
  src: FinanceSources,
  since: Date,
  until: Date = new Date(),
): PlatformFinance {
  const w = (lines: MoneyLine[]) => inWindow(lines, since, until);

  const rentCommissionsFcfa = sum(w(src.rentCommissions));
  const saleCommissionsFcfa = sum(w(src.saleCommissions));
  const subscriptionsFcfa = sum(w(src.subscriptions));
  const boostsFcfa = sum(w(src.boosts));
  const commissionsFcfa = rentCommissionsFcfa + saleCommissionsFcfa;
  const platformRevenueFcfa = commissionsFcfa + subscriptionsFcfa + boostsFcfa;
  const topUps = w(src.walletTopUps);

  return {
    rentCommissionsFcfa,
    saleCommissionsFcfa,
    commissionsFcfa,
    subscriptionsFcfa,
    boostsFcfa,
    platformRevenueFcfa,
    refundsFcfa: sum(w(src.refunds)),
    payoutsFcfa: sum(w(src.payouts)),
    walletTopUpsFcfa: sum(topUps),
    walletTopUpsCount: topUps.length,
    vatIncludedFcfa: Math.round((platformRevenueFcfa * VAT_RATE) / (1 + VAT_RATE)),
  };
}

export interface WaterfallStep {
  label: string;
  value: number;
  type: "positive" | "total";
}

/** Décomposition du revenu plateforme ; vide tant qu'il n'y a aucun revenu. */
export function buildRevenueWaterfall(f: PlatformFinance): WaterfallStep[] {
  if (f.platformRevenueFcfa <= 0) return [];
  return [
    { label: "Commissions loyers", value: f.rentCommissionsFcfa, type: "positive" as const },
    { label: "Commissions ventes", value: f.saleCommissionsFcfa, type: "positive" as const },
    { label: "Abonnements", value: f.subscriptionsFcfa, type: "positive" as const },
    { label: "Boosts", value: f.boostsFcfa, type: "positive" as const },
    { label: "Revenu plateforme", value: f.platformRevenueFcfa, type: "total" as const },
  ].filter((s) => s.type === "total" || s.value > 0);
}

export interface RevenueLine extends MoneyLine {
  kind: RevenueKind;
}

/** Toutes les lignes de revenu de la fenêtre, typées. */
export function revenueLines(src: FinanceSources, since: Date, until: Date = new Date()): RevenueLine[] {
  const tag = (lines: MoneyLine[], kind: RevenueKind): RevenueLine[] =>
    inWindow(lines, since, until).map((l) => ({ ...l, kind }));
  return [
    ...tag(src.rentCommissions, "RENT_COMMISSION"),
    ...tag(src.saleCommissions, "SALE_COMMISSION"),
    ...tag(src.subscriptions, "SUBSCRIPTION"),
    ...tag(src.boosts, "BOOST"),
  ];
}

export interface CountryRevenue {
  code: string;
  revenueFcfa: number;
}

/** Revenu par pays de l'utilisateur à l'origine (ISO alpha-2, « ?? » si inconnu). */
export function revenueByCountry(
  lines: RevenueLine[],
  countryOf: (userId: string) => string | null | undefined,
): CountryRevenue[] {
  const totals = new Map<string, number>();
  for (const l of lines) {
    const code = ((l.userId && countryOf(l.userId)) || "??").toUpperCase();
    totals.set(code, (totals.get(code) ?? 0) + toAmount(l.amount));
  }
  return [...totals.entries()]
    .map(([code, revenueFcfa]) => ({ code, revenueFcfa: Math.round(revenueFcfa) }))
    .sort((a, b) => b.revenueFcfa - a.revenueFcfa);
}

export interface RevenueSource {
  userId: string;
  kinds: RevenueKind[];
  amount: number;
}

/** Classement des utilisateurs qui génèrent le plus de revenu. */
export function topRevenueSources(lines: RevenueLine[], limit = 10): RevenueSource[] {
  const byUser = new Map<string, RevenueSource>();
  for (const l of lines) {
    if (!l.userId) continue;
    const cur = byUser.get(l.userId) ?? { userId: l.userId, kinds: [], amount: 0 };
    cur.amount += toAmount(l.amount);
    if (!cur.kinds.includes(l.kind)) cur.kinds.push(l.kind);
    byUser.set(l.userId, cur);
  }
  return [...byUser.values()]
    .map((s) => ({ ...s, amount: Math.round(s.amount) }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, limit);
}
