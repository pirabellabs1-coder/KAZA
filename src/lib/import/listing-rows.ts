// =============================================================================
// Import CSV — colonnes du modèle et validation des lignes (Lot 2, C5).
// Seuls les champs que le formulaire de création sait valider sont acceptés :
// la validation finale est exactement `createPropertySchema`. Aucune colonne
// ne peut définir le statut, la date de validation ou le propriétaire. Pas de
// photos : elles s'ajoutent ensuite depuis la fiche de l'annonce.
// =============================================================================

import { COUNTRIES } from "@/lib/geo/locations";
import { createPropertySchema, type CreatePropertyFormData } from "@/validators/property";

export interface ImportColumn {
  name: string;
  required: boolean;
  format: string;
  example: string;
}

export const IMPORT_COLUMNS: ImportColumn[] = [
  { name: "reference_externe", required: true, format: "Votre référence unique (lettres, chiffres, - _ /), 64 caractères max.", example: "APT-0012" },
  { name: "titre", required: true, format: "5 à 255 caractères.", example: "Appartement 2 chambres à Cadjèhoun" },
  { name: "description", required: true, format: "20 à 5000 caractères.", example: "Bel appartement lumineux, cuisine équipée, gardien." },
  { name: "offre", required: true, format: "location ou vente.", example: "location" },
  { name: "type", required: true, format: "appartement, maison, studio, villa, chambre, colocation, bureau, commerce ou terrain.", example: "appartement" },
  { name: "prix", required: true, format: "Montant en FCFA, chiffres seulement (loyer mensuel ou prix de vente).", example: "150000" },
  { name: "pays", required: false, format: "Code pays à 2 lettres (BJ par défaut).", example: "BJ" },
  { name: "ville", required: false, format: "Nom de la ville.", example: "Cotonou" },
  { name: "quartier", required: false, format: "Nom du quartier.", example: "Cadjèhoun" },
  { name: "adresse", required: true, format: "5 à 255 caractères (reste privée par défaut).", example: "Rue 12.345, Cadjèhoun" },
  { name: "chambres", required: true, format: "Nombre entier de 0 à 20.", example: "2" },
  { name: "salles_de_bain", required: true, format: "Nombre entier de 0 à 10.", example: "1" },
  { name: "surface_m2", required: true, format: "Surface en m², de 1 à 10 000.", example: "85" },
  { name: "equipements", required: false, format: "Liste séparée par « | ».", example: "Climatisation|Parking|Internet" },
  { name: "latitude", required: false, format: "Nombre décimal (avec longitude).", example: "6.3654" },
  { name: "longitude", required: false, format: "Nombre décimal (avec latitude).", example: "2.4183" },
];

const TYPE_MAP: Record<string, CreatePropertyFormData["propertyType"]> = {
  appartement: "APARTMENT",
  maison: "HOUSE",
  studio: "STUDIO",
  villa: "VILLA",
  chambre: "ROOM",
  colocation: "SHARED_ROOM",
  bureau: "COMMERCIAL",
  commerce: "COMMERCIAL",
  terrain: "LAND",
};

const OFFER_MAP: Record<string, "RENT" | "SALE"> = { location: "RENT", louer: "RENT", vente: "SALE", vendre: "SALE" };

export interface ImportRow {
  line: number;
  ref: string;
  title: string;
  errors: string[];
  data?: CreatePropertyFormData;
}

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();

function num(raw: string): number | undefined {
  const v = raw.replace(/[\s  ]/g, "").replace(",", ".");
  if (v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : Number.NaN;
}

/**
 * Nombre entier (prix en FCFA, chambres, salles de bain). Espaces, points ou
 * virgules acceptés UNIQUEMENT comme séparateurs de milliers (« 150 000 »,
 * « 150.000 », « 150,000 » → 150000). Toute autre forme est une erreur : on ne
 * lit jamais « 150.000 » comme 150.
 */
function intNum(raw: string): number | undefined {
  const v = raw.replace(/[\s  ]/g, "");
  if (v === "") return undefined;
  if (/^\d+$/.test(v)) return Number(v);
  if (/^\d{1,3}(\.\d{3})+$/.test(v) || /^\d{1,3}(,\d{3})+$/.test(v)) return Number(v.replace(/[.,]/g, ""));
  return Number.NaN;
}

/** Colonnes manquantes dans l'en-tête (obligatoires seulement). */
export function missingColumns(headers: string[]): string[] {
  return IMPORT_COLUMNS.filter((c) => c.required && !headers.includes(c.name)).map((c) => c.name);
}

export function mapRow(headers: string[], cells: string[], line: number): ImportRow {
  const get = (name: string) => {
    const i = headers.indexOf(name);
    return i >= 0 ? (cells[i] ?? "").trim() : "";
  };
  const errors: string[] = [];
  const ref = get("reference_externe");
  const title = get("titre");
  if (!ref) errors.push("reference_externe manquante.");
  else if (!/^[A-Za-z0-9][A-Za-z0-9_\-/.]{0,63}$/.test(ref)) errors.push("reference_externe invalide (lettres, chiffres, - _ / . ; 64 caractères max).");

  const offer = OFFER_MAP[fold(get("offre"))];
  if (!offer) errors.push("offre : « location » ou « vente ».");
  const type = TYPE_MAP[fold(get("type"))];
  if (!type) errors.push("type inconnu (appartement, maison, studio, villa, chambre, colocation, bureau, commerce, terrain).");

  const country = (get("pays") || "BJ").toUpperCase();
  const countryRow = COUNTRIES.find((c) => c.code === country);
  if (!countryRow) errors.push(`pays inconnu : ${country}.`);
  // Ville : orthographe de référence si elle est connue (même règle que la recherche).
  const rawCity = get("ville");
  const city = countryRow?.cities.find((c) => fold(c.name) === fold(rawCity))?.name ?? rawCity;

  const price = intNum(get("prix"));
  const bedrooms = intNum(get("chambres"));
  const bathrooms = intNum(get("salles_de_bain"));
  const surface = num(get("surface_m2"));
  const lat = num(get("latitude"));
  const lng = num(get("longitude"));
  for (const [label, v] of [["prix", price], ["chambres", bedrooms], ["salles_de_bain", bathrooms], ["surface_m2", surface], ["latitude", lat], ["longitude", lng]] as const) {
    if (Number.isNaN(v)) {
      errors.push(
        label === "prix" || label === "chambres" || label === "salles_de_bain"
          ? `${label} : nombre attendu (nombre entier, chiffres seulement).`
          : `${label} : nombre attendu.`,
      );
    }
  }
  if ((lat === undefined) !== (lng === undefined)) errors.push("latitude et longitude vont ensemble.");

  const amenities = get("equipements")
    .split("|")
    .map((a) => a.trim())
    .filter(Boolean)
    .slice(0, 30);

  if (errors.length === 0) {
    const parsed = createPropertySchema.safeParse({
      title,
      description: get("description"),
      listingType: offer,
      price,
      bedrooms,
      bathrooms,
      squareMeters: surface,
      propertyType: type,
      address: get("adresse"),
      amenities,
      countryCode: country,
      city: city || undefined,
      neighborhood: get("quartier") || undefined,
      locationLatitude: lat,
      locationLongitude: lng,
      locationAccuracy: lat !== undefined ? "PIN" : undefined,
      exactLocationPublic: false,
    });
    if (parsed.success) return { line, ref, title, errors, data: parsed.data };
    const COLUMN_OF: Record<string, string> = {
      title: "titre",
      description: "description",
      listingType: "offre",
      price: "prix",
      bedrooms: "chambres",
      bathrooms: "salles_de_bain",
      squareMeters: "surface_m2",
      propertyType: "type",
      address: "adresse",
      amenities: "equipements",
      city: "ville",
      neighborhood: "quartier",
      locationLatitude: "latitude",
      locationLongitude: "longitude",
    };
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? "");
      errors.push(`${COLUMN_OF[key] ?? (key || "ligne")} : ${issue.message}`);
    }
  }
  return { line, ref, title, errors };
}
