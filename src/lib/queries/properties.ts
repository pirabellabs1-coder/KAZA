import "server-only";

import type { SupabaseClient } from "@/lib/db/types";

import { createClient } from "@/lib/db/server";
import { getActiveBoostedPropertyIds } from "@/lib/queries/boosts";
import { getAllCities, COUNTRIES } from "@/lib/geo/locations";
import type { Enums } from "@/types/supabase";
import { canViewListing } from "@/lib/listings/visibility";
import { cache } from "react";

// =============================================================================
// Kaabo — Queries propriétés Supabase (server-side)
// Toutes les fonctions retournent des données prêtes à afficher.
// Empty array si aucune donnée — pas d'erreur.
// =============================================================================

export interface PublicProperty {
  id: string;
  title: string;
  description: string;
  /** Type de transaction : "RENT" (location) ou "SALE" (vente). */
  listingType: string;
  price: number;
  bedrooms: number;
  bathrooms: number;
  sqm: number;
  type: string;
  status: string;
  address: string;
  amenities: string[];
  viewsCount: number;
  createdAt: string;
  primaryPhotoUrl: string | null;
  photos: string[];
  /** Vue 360° (image panoramique équirectangulaire), si fournie. */
  panoramaUrl?: string | null;
  /** Visite 360° multi-scènes ordonnée (salon, chambres, extérieur…). */
  panoramaScenes?: Array<{ url: string; label?: string }>;
  /** Annonce mise en avant par un boost actif (sponsorisée). */
  isBoosted: boolean;
  /** Dernière confirmation de disponibilité par le propriétaire (ISO). */
  availabilityConfirmedAt?: string | null;
  /** true si l'adresse affichée est l'adresse complète (accord du propriétaire). */
  exactAddress?: boolean;
  /** Date de validation par la modération (null = jamais validée). */
  approvedAt?: string | null;
  /** Identifiant du propriétaire (contrôle d'accès à la fiche). */
  ownerId?: string | null;
  owner: {
    id: string;
    firstName: string;
    lastName: string;
    role: string;
    isVerified: boolean;
  } | null;
}

const DEFAULT_PHOTO =
  "/images/annonce-sans-photo.svg";

/**
 * Liste les propriétés publiquement visibles (AVAILABLE), avec leur 1ère photo.
 * Tri : plus récentes d'abord.
 * @param limit — nb max (défaut 24)
 */
export async function listPublicProperties(
  options: {
    limit?: number;
    type?: string;
    listingType?: string;
    minPrice?: number;
    maxPrice?: number;
    minBedrooms?: number;
    city?: string;
  } = {},
): Promise<PublicProperty[]> {
  // Loose cast : listing_type n'est pas encore dans les types générés.
  const supabase = (await createClient()) as unknown as SupabaseClient;
  let q = supabase
    .from("properties")
    .select(
      `
      id, title, description, listing_type, price, bedrooms, bathrooms,
      square_meters, property_type, status, address, amenities,
      city, neighborhood, exact_location_public,
      views_count, created_at, panorama_url, panorama_scenes,
      photos:property_photos(photo_url, display_order),
      owner:users!owner_id(id, first_name, last_name, role, is_verified)
    `,
    )
    // Règle publique (src/lib/listings/visibility.ts) : disponible ET validée.
    .eq("status", "AVAILABLE")
    .not("approved_at", "is", null)
    .order("created_at", { ascending: false })
    .limit(options.limit ?? 24);

  if (options.type) q = q.eq("property_type", options.type as Enums<'property_type'>);
  if (options.listingType) q = q.eq("listing_type", options.listingType);
  if (options.minPrice) q = q.gte("price", options.minPrice);
  if (options.maxPrice) q = q.lte("price", options.maxPrice);
  if (options.minBedrooms) q = q.gte("bedrooms", options.minBedrooms);
  if (options.city) q = q.ilike("city", options.city);

  // Les annonces boostées (boost actif) remontent en tête. On charge les ids
  // boostés en parallèle de la requête principale.
  const [{ data, error }, boostedIds] = await Promise.all([
    q,
    getActiveBoostedPropertyIds(),
  ]);
  if (error) {
    console.error("[queries/properties] listPublicProperties:", error.message);
    return [];
  }

  const mapped = (data ?? []).map((p): PublicProperty => {
    const photos = (p.photos as unknown as Array<{ photo_url: string; display_order: number }> | null)
      ?.slice()
      ?.sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0))
      ?.map((ph) => ph.photo_url) ?? [];
    const ownerRow = Array.isArray(p.owner) ? p.owner[0] : p.owner;
    return {
      id: p.id as string,
      title: p.title as string,
      description: p.description as string,
      listingType: (p.listing_type as string) ?? "RENT",
      price: Number(p.price),
      bedrooms: p.bedrooms as number,
      bathrooms: p.bathrooms as number,
      sqm: (p.square_meters as number) ?? 0,
      type: p.property_type as string,
      status: p.status as string,
      address: displayAddress(p, false),
      amenities: (p.amenities as string[]) ?? [],
      viewsCount: (p.views_count as number) ?? 0,
      createdAt: p.created_at as string,
      primaryPhotoUrl: photos[0] ?? DEFAULT_PHOTO,
      photos: photos.length > 0 ? photos : [DEFAULT_PHOTO],
      isBoosted: boostedIds.has(p.id as string),
      owner: ownerRow
        ? {
            id: ownerRow.id as string,
            firstName: ownerRow.first_name as string,
            lastName: ownerRow.last_name as string,
            role: ownerRow.role as string,
            isVerified: Boolean(ownerRow.is_verified),
          }
        : null,
    };
  });

  // Tri stable : annonces boostées d'abord, puis tri normal (created_at DESC
  // déjà appliqué côté SQL, donc on conserve l'ordre relatif d'origine).
  if (boostedIds.size > 0) {
    mapped.sort((a, b) => Number(b.isBoosted) - Number(a.isBoosted));
  }

  return mapped;
}

/**
 * Adresse affichable : l'adresse complète pour le propriétaire (ou si celui-ci
 * a choisi de la rendre publique) ; sinon seulement « Quartier, Ville ».
 * Les anciennes annonces sans ville structurée gardent leur adresse d'origine.
 */
function displayAddress(
  row: { address?: unknown; city?: unknown; neighborhood?: unknown; exact_location_public?: unknown },
  fullAllowed: boolean,
): string {
  const address = typeof row.address === "string" ? row.address : "";
  if (fullAllowed || row.exact_location_public === true) return address;
  const parts = [row.neighborhood, row.city].filter(
    (x): x is string => typeof x === "string" && x.trim().length > 0,
  );
  // Jamais l'adresse saisie sans accord du propriétaire.
  return parts.length > 0 ? parts.join(", ") : "Adresse communiquée par le propriétaire";
}

/** Récupère une propriété par id, avec toutes ses photos */
export async function getPropertyById(
  id: string,
): Promise<PublicProperty | null> {
  const supabase = (await createClient()) as unknown as SupabaseClient;
  const { data, error } = await supabase
    .from("properties")
    .select(
      `
      id, title, description, listing_type, price, bedrooms, bathrooms,
      square_meters, property_type, status, address, amenities,
      city, neighborhood, exact_location_public, owner_id, availability_confirmed_at,
      approved_at, views_count, created_at, panorama_url, panorama_scenes,
      photos:property_photos(photo_url, display_order),
      owner:users!owner_id(id, first_name, last_name, role, is_verified)
    `,
    )
    .eq("id", id)
    .maybeSingle();
  if (error || !data) {
    if (error) console.error("[queries/properties] getPropertyById:", error.message);
    return null;
  }
  const photos = (data.photos as unknown as Array<{ photo_url: string; display_order: number }> | null)
    ?.slice()
    ?.sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0))
    ?.map((ph) => ph.photo_url) ?? [];
  const ownerRow = Array.isArray(data.owner) ? data.owner[0] : data.owner;
  const boostedIds = await getActiveBoostedPropertyIds();
  const {
    data: { user: viewer },
  } = await supabase.auth.getUser();
  // Le propriétaire et l'administration voient l'adresse complète.
  const isOwnerView = Boolean(
    viewer && (viewer.id === (data.owner_id as string) || viewer.user_metadata?.role === "ADMIN"),
  );
  return {
    id: data.id as string,
    title: data.title as string,
    description: data.description as string,
    listingType: (data.listing_type as string) ?? "RENT",
    price: Number(data.price),
    bedrooms: data.bedrooms as number,
    bathrooms: data.bathrooms as number,
    sqm: (data.square_meters as number) ?? 0,
    type: data.property_type as string,
    status: data.status as string,
    address: displayAddress(data, isOwnerView),
    availabilityConfirmedAt: (data.availability_confirmed_at as string | null) ?? null,
    approvedAt: (data.approved_at as string | null) ?? null,
    ownerId: (data.owner_id as string | null) ?? null,
    exactAddress: isOwnerView || data.exact_location_public === true,
    amenities: (data.amenities as string[]) ?? [],
    viewsCount: (data.views_count as number) ?? 0,
    createdAt: data.created_at as string,
    primaryPhotoUrl: photos[0] ?? DEFAULT_PHOTO,
    photos: photos.length > 0 ? photos : [DEFAULT_PHOTO],
    panoramaUrl: (data.panorama_url as string | null) ?? null,
    panoramaScenes:
      (data.panorama_scenes as Array<{ url: string; label?: string }> | null) ??
      [],
    isBoosted: boostedIds.has(data.id as string),
    owner: ownerRow
      ? {
          id: ownerRow.id as string,
          firstName: ownerRow.first_name as string,
          lastName: ownerRow.last_name as string,
          role: ownerRow.role as string,
          isVerified: Boolean(ownerRow.is_verified),
        }
      : null,
  };
}

/**
 * Fiche pour la page publique : null si le visiteur n'a pas le droit de la
 * voir (même réponse qu'une annonce inexistante, rien n'est révélé).
 */
export const getViewablePropertyById = cache(async function getViewablePropertyById(
  id: string,
): Promise<PublicProperty | null> {
  const property = await getPropertyById(id);
  if (!property) return null;
  const supabase = (await createClient()) as unknown as SupabaseClient;
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const allowed = await canViewListing(
    {
      id: property.id,
      status: property.status,
      approvedAt: property.approvedAt ?? null,
      ownerId: property.ownerId ?? property.owner?.id ?? null,
    },
    user ? { id: user.id } : null,
  );
  return allowed ? property : null;
});

/** Stats plateforme pour la landing publique */
export async function getPlatformStats(): Promise<{
  totalProperties: number;
  totalAvailable: number;
  totalUsers: number;
  totalCities: number;
  totalCountries: number;
}> {
  const supabase = await createClient();
  const [props, available, users] = await Promise.all([
    supabase.from("properties").select("id", { count: "exact", head: true }),
    supabase
      .from("properties")
      .select("id", { count: "exact", head: true })
      .eq("status", "AVAILABLE")
      .not("approved_at", "is", null),
    supabase.from("users").select("id", { count: "exact", head: true }),
  ]);

  return {
    totalProperties: props.count ?? 0,
    totalAvailable: available.count ?? 0,
    totalUsers: users.count ?? 0,
    // Villes & pays réellement référencés dans le référentiel géo panafricain.
    totalCities: getAllCities().length,
    totalCountries: COUNTRIES.length,
  };
}
