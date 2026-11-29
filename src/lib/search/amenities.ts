// =============================================================================
// Équipements filtrables de la recherche (Lot 2, C1).
//
// Les annonces portent des libellés libres hérités de deux formulaires :
// l'assistant de création (« Internet », « Sécurité 24/7 ») et l'ancien
// formulaire de modification (« WiFi », « Sécurité », « Gardien »). Le filtre
// accepte tous les synonymes d'un équipement ; aucune donnée n'est réécrite.
// =============================================================================

export interface SearchAmenity {
  /** Clé stable dans l'URL. */
  key: string;
  /** Libellé affiché, identique à celui de l'assistant de création. */
  label: string;
  /** Libellés équivalents rencontrés sur les annonces (dont `label`). */
  synonyms: readonly string[];
}

export const SEARCH_AMENITIES: readonly SearchAmenity[] = [
  { key: "furnished", label: "Meublé", synonyms: ["Meublé"] },
  { key: "ac", label: "Climatisation", synonyms: ["Climatisation"] },
  { key: "parking", label: "Parking", synonyms: ["Parking"] },
  { key: "pool", label: "Piscine", synonyms: ["Piscine"] },
  { key: "garden", label: "Jardin", synonyms: ["Jardin"] },
  { key: "terrace", label: "Terrasse", synonyms: ["Terrasse"] },
  { key: "balcony", label: "Balcon", synonyms: ["Balcon"] },
  { key: "elevator", label: "Ascenseur", synonyms: ["Ascenseur"] },
  { key: "internet", label: "Internet", synonyms: ["Internet", "WiFi", "Wi-Fi", "Wifi"] },
  { key: "security", label: "Sécurité 24/7", synonyms: ["Sécurité 24/7", "Sécurité", "Gardien"] },
  { key: "generator", label: "Groupe électrogène", synonyms: ["Groupe électrogène"] },
  { key: "pets", label: "Animaux acceptés", synonyms: ["Animaux acceptés"] },
];

/** Clés d'URL connues → groupes de synonymes (un groupe par équipement exigé). */
export function amenitySynonymGroups(keys: readonly string[]): string[][] {
  const wanted = new Set(keys);
  return SEARCH_AMENITIES.filter((a) => wanted.has(a.key)).map((a) => [...a.synonyms]);
}
