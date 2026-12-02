import "server-only";

import { getPool } from "@/lib/db/pool";

// =============================================================================
// Kaabo — Queries boosts d'annonce (server-side)
//
// Un boost actif (status = ACTIVE et ends_at > now) doit avoir un effet visible :
// l'annonce remonte en tête de la recherche / des listings publics et reçoit un
// badge « Sponsorisé ». Ce module expose la lecture des property_id boostés.
//
// Lecture par le pool serveur (Lot 2, C2) : la liste des annonces sponsorisées
// est une information publique (badge affiché), mais la RLS de
// `property_boosts` ne laisse voir à un utilisateur que SES boosts. Lue avec
// ses droits, la liste était vide pour les visiteurs et pour la tâche
// d'alertes : le filtre « Annonces mises en avant » ne trouvait jamais rien.
// Seuls les identifiants d'annonces sont lus (ni montant ni acheteur).
// =============================================================================

/**
 * Retourne l'ensemble des `property_id` ayant au moins un boost actif
 * (status = ACTIVE et ends_at dans le futur). Renvoie un `Set` pour un test
 * d'appartenance O(1) côté appelant.
 *
 * Ne lève jamais : en cas d'erreur renvoie un Set vide — l'absence de boost ne
 * doit pas casser l'affichage des annonces.
 */
export async function getActiveBoostedPropertyIds(): Promise<Set<string>> {
  try {
    const { rows } = await getPool().query<{ property_id: string }>(
      `SELECT DISTINCT property_id::text AS property_id
         FROM public.property_boosts
        WHERE status = 'ACTIVE' AND ends_at > NOW() AND property_id IS NOT NULL`,
    );
    return new Set(rows.map((r) => r.property_id));
  } catch (err) {
    console.error("[queries/boosts] getActiveBoostedPropertyIds:", err instanceof Error ? err.message : err);
    return new Set();
  }
}
