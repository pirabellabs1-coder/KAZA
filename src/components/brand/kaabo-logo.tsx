import { cn } from "@/lib/utils";

/**
 * Logo Kaabo — le « K d'accueil » : un K aux extrémités arrondies dans une
 * tuile, accompagné d'un point vert (le logement repéré sur la carte, la
 * lumière allumée qui dit « bienvenue » — « káàbọ̀ » en yoruba).
 *
 *   variant="navy"  : tuile bleu nuit, K blanc   → sur fond clair
 *   variant="white" : tuile blanche, K bleu nuit → sur fond sombre ou photo
 *
 * Fichiers sources : public/brand/. Règles d'usage : docs/brand/IDENTITE.md.
 */
export function KaaboMark({
  variant = "navy",
  className,
  title,
}: {
  variant?: "navy" | "white";
  className?: string;
  /** Texte alternatif ; omis quand le nom « Kaabo » est écrit juste à côté. */
  title?: string;
}) {
  const tile = variant === "navy" ? "#1A3A52" : "#FFFFFF";
  const letter = variant === "navy" ? "#FFFFFF" : "#1A3A52";
  return (
    <svg
      viewBox="0 0 64 64"
      className={cn("size-9 shrink-0", className)}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      <rect width="64" height="64" rx="15" fill={tile} />
      <path d="M21 16v32" fill="none" stroke={letter} strokeWidth="7.5" strokeLinecap="round" />
      <path
        d="M40 22 26 34.5 43.5 48"
        fill="none"
        stroke={letter}
        strokeWidth="7.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="48" cy="14.5" r="4.6" fill="#4CAF50" />
    </svg>
  );
}
