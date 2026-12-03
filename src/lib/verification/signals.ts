import "server-only";

import type { Pool } from "pg";

// =============================================================================
// Anti-fraude — signaux non visuels (Lot 2, C4).
//
// Ajoutés au moteur existant (src/lib/verification/run.ts) : même score, même
// table. Chaque signal est un constat lisible par la modération uniquement,
// jamais montré au propriétaire ni au public. Aucun service externe payant.
//
// Poids (niveau → points, voir WEIGHT dans run.ts : info 3, warning 12, danger 35) :
//   description quasi identique à une annonce d'un autre compte : ≥ 0,90 danger, ≥ 0,80 warning
//   même adresse précise qu'une annonce d'un autre propriétaire   : warning
//   numéro de téléphone présent sur des annonces d'autres comptes : warning
//   prix hors [médiane / 3 ; médiane × 3] (≥ 5 comparables publics) : warning
//   plus de 5 annonces créées en 24 h par le même compte            : warning
//   compte de moins de 7 jours, identité non vérifiée               : warning
// =============================================================================

export const RULES_VERSION = "c4-2026-12-03";

/** Accents retirés en SQL de la même façon qu'en JavaScript (normalizeAddress). */
const SQL_ACCENTS_FROM = "àáâãäåèéêëìíîïòóôõöùúûüýÿçñœæ";
const SQL_ACCENTS_TO = "aaaaaaeeeeiiiiooooouuuuyycnoa";

export interface SignalFinding {
  code: string;
  level: "info" | "warning" | "danger";
  title: string;
  detail: string;
}

/** Adresse comparable : minuscules, sans accents ni ponctuation ni espaces multiples. */
export function normalizeAddress(address: string | null | undefined): string {
  return (address ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Numéros de téléphone (8 chiffres significatifs ou plus) écrits dans un texte. */
export function extractPhones(text: string | null | undefined): string[] {
  const out = new Set<string>();
  for (const m of (text ?? "").matchAll(/(?:\+?\d[\d\s.\-()]{6,}\d)/g)) {
    const digits = m[0].replace(/\D/g, "");
    if (digits.length >= 8 && digits.length <= 15) out.add(digits.slice(-8));
  }
  return [...out];
}

/** Médiane d'une liste de nombres (liste non vide). */
export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Prix anormal par rapport à la médiane des comparables (null si trop peu de comparables). */
export function priceAnomaly(price: number, comparables: number[]): { median: number; ratio: number } | null {
  if (comparables.length < 5 || !(price > 0)) return null;
  const med = median(comparables);
  if (!(med > 0)) return null;
  const ratio = price / med;
  return ratio < 1 / 3 || ratio > 3 ? { median: med, ratio } : null;
}

interface Subject {
  id: string;
  owner_id: string;
  title: string | null;
  description: string | null;
  address: string | null;
  city: string | null;
  neighborhood: string | null;
  price: string | null;
  property_type: string;
  listing_type: string | null;
  created_at: Date;
  owner_created_at: Date | null;
  owner_verified: boolean | null;
}

const fcfa = (n: number) => `${Math.round(n).toLocaleString("fr-FR").replace(/ | /g, " ")} FCFA`;

export async function collectListingSignals(pool: Pool, propertyId: string): Promise<SignalFinding[]> {
  const findings: SignalFinding[] = [];
  const { rows } = await pool.query<Subject>(
    `SELECT p.id, p.owner_id, p.title, p.description, p.address, p.city, p.neighborhood, p.price::text AS price,
            p.property_type::text AS property_type, p.listing_type::text AS listing_type, p.created_at,
            u.created_at AS owner_created_at, u.is_verified AS owner_verified
       FROM public.properties p LEFT JOIN public.users u ON u.id = p.owner_id
      WHERE p.id = $1`,
    [propertyId],
  );
  const s = rows[0];
  if (!s) return findings;

  // 1. Description quasi identique chez un autre compte.
  const description = (s.description ?? "").trim();
  if (description.length >= 80) {
    const sim = await pool.query<{ id: string; sim: number; older: boolean }>(
      `SELECT id, similarity(description, $1) AS sim, created_at < $4::timestamptz AS older
         FROM public.properties
        WHERE id <> $2 AND owner_id <> $3 AND description IS NOT NULL
          AND description % $1
        ORDER BY sim DESC LIMIT 3`,
      [description, s.id, s.owner_id, s.created_at],
    );
    const best = sim.rows.find((r) => r.sim >= 0.8);
    if (best) {
      findings.push({
        code: "similar_description",
        level: best.sim >= 0.9 ? "danger" : "warning",
        title: "Description reprise d'une autre annonce",
        // Qui a copié qui : l'ancienneté oriente le modérateur.
        detail: `Texte similaire à ${Math.round(best.sim * 100)} % à l'annonce ${best.id} d'un autre compte, publiée ${best.older ? "avant" : "après"} celle-ci.`,
      });
    }
  }

  // 2. Même adresse chez un autre propriétaire. Seulement pour une adresse
  //    précise (au moins un chiffre : lot, rue, carré…), différente du simple
  //    nom de ville ou de quartier : sinon tout un quartier serait signalé.
  const addr = normalizeAddress(s.address);
  const vague = new Set([normalizeAddress(s.city), normalizeAddress(s.neighborhood)]);
  if (addr.length >= 8 && /\d/.test(addr) && !vague.has(addr)) {
    const same = await pool.query<{ id: string }>(
      `SELECT id FROM public.properties
        WHERE id <> $1 AND owner_id <> $2 AND status::text <> 'ARCHIVED'
          AND btrim(regexp_replace(translate(lower(address), $4, $5), '[^a-z0-9]+', ' ', 'g')) = $3
        LIMIT 3`,
      [s.id, s.owner_id, addr, SQL_ACCENTS_FROM, SQL_ACCENTS_TO],
    );
    if (same.rows.length > 0) {
      findings.push({
        code: "same_address",
        level: "warning",
        title: "Adresse déjà publiée par un autre propriétaire",
        detail: `Même adresse que ${same.rows.length} annonce(s) d'autres comptes : ${same.rows.map((r) => r.id).join(", ")}.`,
      });
    }
  }

  // 3. Téléphone écrit dans l'annonce et présent sur des annonces d'autres
  //    comptes : numéros extraits un par un des deux côtés (pas de collision
  //    entre nombres voisins). « À vérifier » : des agences partagent
  //    légitimement un numéro.
  const phones = extractPhones(`${s.title ?? ""} ${description}`);
  if (phones.length > 0) {
    const shared = await pool.query<{ n: string }>(
      `SELECT count(DISTINCT o.owner_id) AS n
         FROM public.properties o,
              LATERAL regexp_matches(coalesce(o.title, '') || ' ' || coalesce(o.description, ''), '\\+?\\d[\\d\\s.\\-()]{6,}\\d', 'g') AS m(v)
        WHERE o.id <> $1 AND o.owner_id <> $2
          AND length(regexp_replace(m.v[1], '\\D', '', 'g')) BETWEEN 8 AND 15
          AND right(regexp_replace(m.v[1], '\\D', '', 'g'), 8) = ANY($3::text[])`,
      [s.id, s.owner_id, phones],
    );
    const n = Number(shared.rows[0]?.n ?? 0);
    if (n > 0) {
      findings.push({
        code: "shared_phone",
        level: "warning",
        title: "Numéro de téléphone utilisé par d'autres comptes",
        detail: `Un numéro écrit dans l'annonce apparaît aussi sur des annonces de ${n} autre(s) compte(s).`,
      });
    }
  }

  // 4. Prix anormal (au moins 5 annonces publiques comparables).
  const price = Number(s.price ?? 0);
  if (s.city && price > 0) {
    const comp = await pool.query<{ price: string }>(
      `SELECT price::text AS price FROM public.properties
        WHERE id <> $1 AND status = 'AVAILABLE' AND approved_at IS NOT NULL
          AND lower(city) = lower($2) AND property_type::text = $3
          AND listing_type::text IS NOT DISTINCT FROM $4 AND price > 0
        LIMIT 500`,
      [s.id, s.city, s.property_type, s.listing_type],
    );
    const anomaly = priceAnomaly(price, comp.rows.map((r) => Number(r.price)));
    if (anomaly) {
      findings.push({
        code: "price_anomaly",
        level: "warning",
        title: anomaly.ratio < 1 ? "Prix anormalement bas" : "Prix anormalement élevé",
        detail: `${fcfa(price)} contre une médiane de ${fcfa(anomaly.median)} pour ${comp.rows.length} annonces comparables (${s.city}).`,
      });
    }
  }

  // 5. Rythme de publication.
  // Bornes calculées en SQL (précision microseconde : une date relue en
  // JavaScript, tronquée à la milliseconde, exclurait l'annonce elle-même).
  const burst = await pool.query<{ n: string }>(
    `SELECT count(*) AS n FROM public.properties o, public.properties s
      WHERE s.id = $1 AND o.owner_id = s.owner_id
        AND o.created_at BETWEEN s.created_at - INTERVAL '24 hours' AND s.created_at`,
    [s.id],
  );
  const created24h = Number(burst.rows[0]?.n ?? 0);
  if (created24h > 5) {
    findings.push({
      code: "burst",
      level: "warning",
      title: "Nombreuses annonces en peu de temps",
      detail: `${created24h} annonces créées par ce compte en 24 heures.`,
    });
  }

  // 6. Compte récent et identité non vérifiée.
  if (s.owner_created_at && !s.owner_verified) {
    const days = (s.created_at.getTime() - new Date(s.owner_created_at).getTime()) / 86_400_000;
    if (days < 7) {
      findings.push({
        code: "new_unverified_account",
        level: "warning",
        title: "Compte récent non vérifié",
        detail: `Compte créé ${Math.max(0, Math.floor(days))} jour(s) avant l'annonce, identité non vérifiée.`,
      });
    }
  }

  return findings;
}
