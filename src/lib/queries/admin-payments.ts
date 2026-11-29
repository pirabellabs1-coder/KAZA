// =============================================================================
// Kaabo — Admin / Transactions globales (server-only)
// Lecture agrégée de la table `payments` pour la vue admin. Best-effort :
// en cas d'erreur Supabase on logge et on retourne un tableau vide.
// =============================================================================

import "server-only";

import type { SupabaseClient } from "@/lib/db/types";

import { createClient } from "@/lib/db/server";
import { commissionFor, paymentPurposeLabel } from "@/lib/finance/platform-finance";
import { getCommissionRates } from "@/lib/queries/admin-finance";
import type {
  PaymentMethod,
  PaymentRow,
  PaymentStatus,
} from "@/app/(admin)/admin/payments/payments-table";

// Les relations FK ne sont pas exposées dans le client typé Database — on
// utilise un client loose pour les jointures imbriquées.
async function getLooseClient(): Promise<SupabaseClient> {
  return (await createClient()) as unknown as SupabaseClient;
}

// Mapping enum DB `payment_status` -> statut attendu par <PaymentsTable>.
function mapStatus(dbStatus: string): PaymentStatus {
  switch (dbStatus) {
    case "COMPLETED":
      return "success";
    case "FAILED":
      return "failed";
    case "REFUNDED":
      return "refunded";
    case "PENDING":
    case "PROCESSING":
    default:
      return "pending";
  }
}

// Mapping enum DB `payment_method` -> méthode attendue par <PaymentsTable>.
function mapMethod(dbMethod: string | null): PaymentMethod {
  switch (dbMethod) {
    case "CARD":
      return "card";
    case "WALLET":
      return "kaza_wallet";
    case "MOBILE_MONEY":
    case "BANK_TRANSFER":
    case "CASH":
    default:
      return "kaza_pay";
  }
}

function fullName(
  firstName?: string | null,
  lastName?: string | null,
): string {
  const value = `${firstName ?? ""} ${lastName ?? ""}`.trim();
  return value.length > 0 ? value : "Utilisateur";
}

/**
 * Liste les derniers paiements de la plateforme (tous objets : loyers,
 * recharges, abonnements…), avec leur objet et la part revenue Kaabo,
 * mappés vers le type `PaymentRow` consommé par <PaymentsTable>.
 * Trié par `created_at` desc, limité à 200 lignes.
 */
export async function listAllPayments(): Promise<PaymentRow[]> {
  try {
    const supabase = await getLooseClient();
    const [rates, { data, error }] = await Promise.all([
      getCommissionRates(),
      supabase
        .from("payments")
        .select(
          `
          id, amount, status, payment_method, payment_date, created_at, user_id, purpose, rental_id,
          rental:rentals(property:properties(id, title)),
          user:users!payments_user_id_fkey(first_name, last_name, email)
        `,
        )
        .order("created_at", { ascending: false })
        .limit(200),
    ]);

    if (error) {
      console.error("[admin-payments] listAllPayments:", error.message);
      return [];
    }

    // Commission réellement retenue sur le séquestre de chaque location
    // (lecture admin autorisée par 00081). Best-effort : sans elle, la ligne
    // affiche le taux applicable au lieu du montant.
    const rentalIds = [
      ...new Set(
        ((data ?? []) as Array<Record<string, unknown>>)
          .filter((r) => String(r.purpose ?? "RENT").toUpperCase() === "RENT" && r.rental_id)
          .map((r) => String(r.rental_id)),
      ),
    ];
    const escrowByRental = new Map<string, { status: string; commissionFcfa: number }>();
    if (rentalIds.length > 0) {
      const { data: escrows, error: escrowErr } = await supabase
        .from("escrow_payments")
        .select("rental_id, status, commission_fcfa")
        .in("rental_id", rentalIds);
      if (escrowErr) {
        console.error("[admin-payments] escrow:", escrowErr.message);
      }
      for (const e of (escrows ?? []) as Array<Record<string, unknown>>) {
        escrowByRental.set(String(e.rental_id), {
          status: String(e.status ?? ""),
          commissionFcfa: Number(e.commission_fcfa ?? 0),
        });
      }
    }

    return (data ?? []).map((row: Record<string, unknown>): PaymentRow => {
      const rental = (row.rental ?? null) as {
        property?: { id?: string | null; title?: string | null } | null;
      } | null;
      const user = (row.user ?? null) as {
        first_name?: string | null;
        last_name?: string | null;
        email?: string | null;
      } | null;
      const property = rental?.property ?? null;

      const date =
        (row.payment_date as string | null) ??
        (row.created_at as string | null) ??
        new Date().toISOString();

      const purpose = String(row.purpose ?? "RENT").toUpperCase();
      const amount = Number(row.amount ?? 0);
      const dbStatus = String(row.status ?? "PENDING");
      const status = mapStatus(dbStatus);
      const escrow = row.rental_id
        ? escrowByRental.get(String(row.rental_id)) ?? null
        : null;

      return {
        id: String(row.id ?? ""),
        date,
        userName: fullName(user?.first_name, user?.last_name),
        userEmail: user?.email ?? "",
        propertyTitle: property?.title ?? "—",
        propertyId: property?.id ?? "",
        amount,
        status,
        method: mapMethod((row.payment_method as string | null) ?? null),
        purpose,
        purposeLabel: paymentPurposeLabel(purpose),
        ...commissionFor({ purpose, dbStatus, amount, rates, escrow }),
      };
    });
  } catch (err) {
    console.error("[admin-payments] listAllPayments (exception):", err);
    return [];
  }
}
