// =============================================================================
// Kaabo - Catalogue pays / réseaux Mobile Money (FeexPay, API v2)
// =============================================================================
// Source de vérité des pays et opérateurs proposés au paiement. Partagé entre
// le serveur (adaptateur `feexpay.ts` : canal d'API, normalisation du numéro)
// et le client (Kaabo Pay : choix du pays, de l'opérateur, saisie du numéro).
//
// Liste alignée sur la documentation FeexPay (docs.feexpay.me, collection
// « Payin ») : Bénin, Burkina Faso, Côte d'Ivoire, Sénégal, Togo, Congo.
// `reseau` = clé interne ; le canal d'API correspondant est dans feexpay.ts.
// =============================================================================

export type OperatorBrand =
  | "mtn"
  | "moov"
  | "celtiis"
  | "orange"
  | "wave"
  | "free"
  | "togocom";

export interface MoMoNetwork {
  /** Clé interne envoyée au serveur (traduite en canal d'API FeexPay). */
  reseau: string;
  /** Libellé affiché au client. */
  label: string;
  /** Marque de l'opérateur (logo affiché sur Kaabo Pay). */
  brand: OperatorBrand;
  /** Couleur de marque de l'opérateur. */
  color?: string;
}

export interface MoMoCountry {
  /** Code ISO-2. */
  code: string;
  /** Nom affiché. */
  name: string;
  /** Indicatif téléphonique international sans `+`. */
  dialCode: string;
  /** Drapeau emoji (repli texte). */
  flag: string;
  /** Longueur attendue du numéro local (sans indicatif), pour l'aide à la saisie. */
  localLength: number;
  /** Exemple de numéro local, affiché dans le champ. */
  example: string;
  /** Réseaux Mobile Money disponibles. */
  networks: MoMoNetwork[];
}

export const FEEXPAY_COUNTRIES: MoMoCountry[] = [
  {
    code: "BJ",
    name: "Bénin",
    dialCode: "229",
    flag: "🇧🇯",
    localLength: 10,
    example: "01 97 00 00 00",
    networks: [
      { reseau: "MTN", label: "MTN MoMo", brand: "mtn", color: "#FFCC00" },
      { reseau: "MOOV", label: "Moov Money", brand: "moov", color: "#0066B3" },
      { reseau: "CELTIIS", label: "Celtiis Cash", brand: "celtiis", color: "#E30613" },
    ],
  },
  {
    code: "CI",
    name: "Côte d'Ivoire",
    dialCode: "225",
    flag: "🇨🇮",
    localLength: 10,
    example: "07 07 00 00 00",
    networks: [
      { reseau: "ORANGE CI", label: "Orange Money", brand: "orange", color: "#FF7900" },
      { reseau: "WAVE CI", label: "Wave", brand: "wave", color: "#1DC8FF" },
      { reseau: "MTN CI", label: "MTN MoMo", brand: "mtn", color: "#FFCC00" },
      { reseau: "MOOV CI", label: "Moov Money", brand: "moov", color: "#0066B3" },
    ],
  },
  {
    code: "SN",
    name: "Sénégal",
    dialCode: "221",
    flag: "🇸🇳",
    localLength: 9,
    example: "77 000 00 00",
    networks: [
      { reseau: "WAVE SN", label: "Wave", brand: "wave", color: "#1DC8FF" },
      { reseau: "ORANGE SN", label: "Orange Money", brand: "orange", color: "#FF7900" },
      { reseau: "FREE SN", label: "Free Money", brand: "free", color: "#CD1E25" },
    ],
  },
  {
    code: "TG",
    name: "Togo",
    dialCode: "228",
    flag: "🇹🇬",
    localLength: 8,
    example: "90 00 00 00",
    networks: [
      { reseau: "TOGOCOM TG", label: "T-Money", brand: "togocom", color: "#FFD100" },
      { reseau: "MOOV TG", label: "Moov Money (Flooz)", brand: "moov", color: "#0066B3" },
    ],
  },
  {
    code: "BF",
    name: "Burkina Faso",
    dialCode: "226",
    flag: "🇧🇫",
    localLength: 8,
    example: "70 00 00 00",
    networks: [
      { reseau: "ORANGE BF", label: "Orange Money", brand: "orange", color: "#FF7900" },
      { reseau: "MOOV BF", label: "Moov Money", brand: "moov", color: "#0066B3" },
      { reseau: "WAVE BF", label: "Wave", brand: "wave", color: "#1DC8FF" },
    ],
  },
  {
    code: "CG",
    name: "Congo",
    dialCode: "242",
    flag: "🇨🇬",
    localLength: 9,
    example: "06 600 00 00",
    networks: [{ reseau: "MTN CG", label: "MTN MoMo", brand: "mtn", color: "#FFCC00" }],
  },
];

export function getCountry(code: string): MoMoCountry | undefined {
  return FEEXPAY_COUNTRIES.find((c) => c.code === code.toUpperCase());
}

/** Indicatif d'un pays (sans `+`), ou "229" (Bénin) par défaut. */
export function dialCodeFor(code: string): string {
  return getCountry(code)?.dialCode ?? "229";
}
