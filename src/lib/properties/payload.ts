// =============================================================================
// Ligne `properties` à partir des données validées du formulaire de création.
// Partagée par le formulaire (createProperty) et l'import CSV (Lot 2, C5) :
// une seule façon de construire une annonce.
// =============================================================================

import type { CreatePropertyFormData } from "@/validators/property";

/** lat/lng → WKT POINT EPSG:4326 attendu par PostGIS ; null si incomplet. */
export function toGeographyPoint(lat?: number, lng?: number): string | null {
  if (typeof lat !== "number" || typeof lng !== "number") return null;
  return `SRID=4326;POINT(${lng} ${lat})`;
}

export function buildPropertyRow(
  ownerId: string,
  data: CreatePropertyFormData,
  status: "AVAILABLE" | "PENDING_REVIEW",
  extra: { importRef?: string } = {},
): Record<string, unknown> {
  return {
    owner_id: ownerId,
    title: data.title,
    description: data.description,
    listing_type: data.listingType,
    price: data.price,
    bedrooms: data.bedrooms,
    bathrooms: data.bathrooms,
    square_meters: data.squareMeters,
    property_type: data.propertyType,
    address: data.address,
    amenities: data.amenities,
    panorama_scenes: data.panorama360Scenes ?? [],
    // Compat : 1ʳᵉ scène (ou URL simple) comme panorama principal.
    panorama_url: data.panorama360Scenes?.[0]?.url || data.panorama360Url || null,
    location: toGeographyPoint(data.locationLatitude, data.locationLongitude),
    country_code: data.countryCode?.toUpperCase() ?? null,
    city: data.city || null,
    neighborhood: data.neighborhood || null,
    location_accuracy:
      typeof data.locationLatitude === "number" && typeof data.locationLongitude === "number"
        ? (data.locationAccuracy ?? "PIN")
        : null,
    // Par défaut, l'adresse et la position exactes restent privées.
    exact_location_public: data.exactLocationPublic ?? false,
    status,
    // Publication directe = annonce validée d'office (propriétaire vérifié).
    approved_at: status === "AVAILABLE" ? new Date().toISOString() : null,
    ...(extra.importRef ? { import_ref: extra.importRef } : {}),
  };
}
