// =============================================================================
// Kaabo - Admin / Transactions globales
// =============================================================================

import { Wallet, PiggyBank, Percent, Landmark } from "lucide-react";
import { StatsCard } from "@/components/dashboard/stats-card";
import { StatsGrid } from "@/components/admin/stats-grid";
import { formatPrice } from "@/lib/utils";
import { listAllPayments } from "@/lib/queries/admin-payments";
import { getPlatformFinance } from "@/lib/queries/admin-finance";
import { PaymentsTable } from "./payments-table";

export const dynamic = "force-dynamic";

export default async function AdminPaymentsPage() {
  // Les recharges de portefeuille sont l'argent des utilisateurs : elles sont
  // comptées à part et n'entrent jamais dans le revenu (calcul partagé avec
  // /admin/finance, voir src/lib/finance/platform-finance.ts).
  const [allPayments, finance] = await Promise.all([
    listAllPayments(),
    getPlatformFinance(30),
  ]);
  const { summary, rates, escrowHeldFcfa, missingSources } = finance;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="font-heading text-2xl font-bold text-kaza-navy lg:text-3xl">
          Transactions globales
        </h1>
        <p className="text-sm text-muted-foreground">
          Les {allPayments.length} derniers paiements de la plateforme. Seules les
          commissions, abonnements et boosts sont un revenu pour Kaabo.
        </p>
        {missingSources.length > 0 && (
          <p role="status" className="text-xs text-amber-700">
            Données partielles : {missingSources.join(", ")} illisible(s) pour
            le moment.
          </p>
        )}
      </div>

      <StatsGrid cols={4}>
        <StatsCard
          title="Revenu plateforme 30j"
          value={formatPrice(summary.platformRevenueFcfa)}
          icon={Wallet}
          trend={{ label: "Commissions + abonnements + boosts", type: "neutral" }}
        />
        <StatsCard
          title="Recharges portefeuille 30j"
          value={formatPrice(summary.walletTopUpsFcfa)}
          icon={PiggyBank}
          trend={{
            label: `${summary.walletTopUpsCount} recharge(s) · argent des utilisateurs, hors revenu`,
            type: "neutral",
          }}
        />
        <StatsCard
          title="Commissions Kaabo 30j"
          value={formatPrice(summary.commissionsFcfa)}
          icon={Percent}
          trend={{
            label: `Loyers ${rates.rentPct} % (à la libération) · ventes ${rates.salePct} % (à la conclusion)`,
            type: "neutral",
          }}
        />
        <StatsCard
          title="Fonds en séquestre"
          value={formatPrice(escrowHeldFcfa)}
          icon={Landmark}
          trend={{ label: "Séquestres pas encore libérés (loyer + caution)", type: "neutral" }}
        />
      </StatsGrid>

      <PaymentsTable rows={allPayments} />
    </div>
  );
}
