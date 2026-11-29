import "server-only";

import { createAdminClient } from "@/lib/db/admin";
import type { SupabaseClient } from "@/lib/db/types";

// =============================================================================
// Kaabo — Règle unique de visibilité des annonces (Lot 2, C0)
// -----------------------------------------------------------------------------
// Une annonce est PUBLIQUE seulement si elle est disponible ET validée par la
// modération (approved_at renseigné) : le statut « disponible » seul ne suffit
// pas. Toute lecture publique (fiche, recherche, listes, plan du site, API)
// applique cette règle ; la base la double par un déclencheur (00080).
//
// Hors du public :
//   - le propriétaire et l'administration voient toujours l'annonce ;
//   - une annonce réservée, louée ou vendue reste visible pour les acteurs
//     réels de la transaction (règle validée le 29/11) :
//       location   : PENDING, ACTIVE ; COMPLETED jusqu'à 90 jours après la fin ;
//       offre      : PENDING, ACCEPTED, DEPOSIT_PAID, CLOSED ;
//       candidature: PENDING, ACCEPTED ;
//       visite     : jamais (une visite ne donne pas accès à un bien réservé,
//                    loué ou vendu) ;
//     tout autre état (refusé, annulé, retiré, résilié…) ne donne aucun accès ;
//   - brouillon, en attente, hors marché et archivée : propriétaire et
//     administration uniquement.
// =============================================================================

/** Fragment SQL (alias `p`) des annonces publiques. */
export const PUBLIC_LISTING_SQL = `p.status = 'AVAILABLE' AND p.approved_at IS NOT NULL`;

/** Statuts qu'une personne liée à l'annonce peut encore consulter. */
const PARTICIPANT_STATUSES = new Set(["RESERVED", "RENTED", "SOLD"]);

/** États de lien qui donnent accès (voir l'en-tête). */
export const LINK_RULES = {
  rentalActive: ["PENDING", "ACTIVE"],
  rentalCompletedGraceDays: 90,
  offer: ["PENDING", "ACCEPTED", "DEPOSIT_PAID", "CLOSED"],
  application: ["PENDING", "ACCEPTED"],
} as const;

/** Décalage du Bénin (UTC+1, sans heure d'été) : les dates de bail sont locales. */
const BENIN_OFFSET_MS = 60 * 60 * 1000;

/**
 * Date (AAAA-MM-JJ, heure du Bénin) en deçà de laquelle une location terminée
 * ne donne plus accès. Borne incluse : fin de bail il y a exactement 90 jours
 * → accès encore accordé ce jour-là.
 */
export function completedCutoff(now: Date): string {
  const d = new Date(now.getTime() + BENIN_OFFSET_MS - LINK_RULES.rentalCompletedGraceDays * 86_400_000);
  return d.toISOString().slice(0, 10);
}

export interface ListingVisibilityRow {
  id: string;
  status: string;
  approvedAt: string | null;
  ownerId: string | null;
}

export interface ListingViewer {
  id: string;
}

/** Même règle que PUBLIC_LISTING_SQL, côté TypeScript. */
export function isPubliclyVisible(row: Pick<ListingVisibilityRow, "status" | "approvedAt">): boolean {
  return row.status === "AVAILABLE" && Boolean(row.approvedAt);
}

/**
 * Le visiteur peut-il consulter la fiche ? Réponse négative = 404 non
 * révélatrice (même réponse qu'une annonce inexistante).
 */
export async function canViewListing(
  row: ListingVisibilityRow,
  viewer: ListingViewer | null,
  now: Date = new Date(),
): Promise<boolean> {
  if (isPubliclyVisible(row)) return true;
  if (!viewer) return false;
  if (row.ownerId && viewer.id === row.ownerId) return true;

  const admin = createAdminClient() as unknown as SupabaseClient;

  // Rôle lu en base (source de vérité), pas dans le jeton.
  const { data: me } = await admin.from("users").select("role").eq("id", viewer.id).maybeSingle();
  if ((me as { role?: string } | null)?.role === "ADMIN") return true;

  if (!PARTICIPANT_STATUSES.has(row.status)) return false;

  const head = { count: "exact" as const, head: true };
  const linked = await Promise.all([
    admin
      .from("rentals")
      .select("id", head)
      .eq("property_id", row.id)
      .eq("tenant_id", viewer.id)
      .in("status", [...LINK_RULES.rentalActive]),
    admin
      .from("rentals")
      .select("id", head)
      .eq("property_id", row.id)
      .eq("tenant_id", viewer.id)
      .eq("status", "COMPLETED")
      .gte("end_date", completedCutoff(now)),
    admin
      .from("property_offers")
      .select("id", head)
      .eq("property_id", row.id)
      .eq("buyer_id", viewer.id)
      .in("status", [...LINK_RULES.offer]),
    admin
      .from("rental_applications")
      .select("id", head)
      .eq("property_id", row.id)
      .eq("tenant_id", viewer.id)
      .in("status", [...LINK_RULES.application]),
  ]);
  return linked.some((r) => (r.count ?? 0) > 0);
}

/**
 * Remet une annonce sur le marché depuis `fromStatus` (fin de bail, annulation
 * de réservation…) : « disponible » si elle est validée, sinon « en attente de
 * modération ». Deux mises à jour conditionnelles, sans lecture préalable : pas
 * de fenêtre où l'annonce serait publique sans validation.
 */
export async function relistProperty(
  client: SupabaseClient,
  propertyId: string,
  fromStatus: "RENTED" | "RESERVED",
): Promise<{ error: unknown }> {
  const approved = await client
    .from("properties")
    .update({ status: "AVAILABLE" })
    .eq("id", propertyId)
    .eq("status", fromStatus)
    .not("approved_at", "is", null);
  if (approved.error) return { error: approved.error };
  const pending = await client
    .from("properties")
    .update({ status: "PENDING_REVIEW" })
    .eq("id", propertyId)
    .eq("status", fromStatus)
    .is("approved_at", null);
  return { error: pending.error };
}
