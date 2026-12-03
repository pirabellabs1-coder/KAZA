import type { OperatorBrand } from "@/lib/payments/feexpay-countries";
import { cn } from "@/lib/utils";

/**
 * Pastilles des moyens de paiement (Kaabo Pay). Évocation des marques par
 * leurs couleurs et leur nom, pour que chacun reconnaisse son opérateur d'un
 * coup d'œil — usage descriptif (« payer avec… »), pas une reproduction des
 * logos officiels.
 */
const STYLES: Record<
  OperatorBrand | "card",
  { bg: string; fg: string; text: string; font?: string; ring?: string }
> = {
  mtn: { bg: "#FFCC00", fg: "#000000", text: "MTN", font: "900" },
  moov: { bg: "#005BAA", fg: "#FFFFFF", text: "moov", font: "800" },
  celtiis: { bg: "#E30613", fg: "#FFFFFF", text: "celtiis", font: "800" },
  orange: { bg: "#000000", fg: "#FF7900", text: "orange", font: "800" },
  wave: { bg: "#1DC8FF", fg: "#FFFFFF", text: "wave", font: "800" },
  free: { bg: "#CD1E25", fg: "#FFFFFF", text: "free", font: "900" },
  togocom: { bg: "#FFD100", fg: "#C8102E", text: "T-Money", font: "900" },
  card: { bg: "#FFFFFF", fg: "#1A1F71", text: "VISA", font: "900", ring: "#E5E7EB" },
};

export function OperatorLogo({
  brand,
  className,
}: {
  brand: OperatorBrand | "card";
  className?: string;
}) {
  const s = STYLES[brand];
  if (brand === "orange") {
    // Carré orange caractéristique, nom en blanc en bas à gauche.
    return (
      <span
        aria-hidden="true"
        className={cn("inline-flex size-10 shrink-0 items-end rounded-lg bg-[#FF7900] p-1", className)}
      >
        <span className="text-[9px] font-extrabold leading-none text-white">orange</span>
      </span>
    );
  }
  if (brand === "card") {
    return (
      <span
        aria-hidden="true"
        className={cn(
          "inline-flex h-10 w-14 shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg bg-white ring-1 ring-gray-200",
          className,
        )}
      >
        <span className="text-[11px] font-black italic leading-none tracking-tight text-[#1A1F71]">VISA</span>
        <span className="flex">
          <span className="size-3 rounded-full bg-[#EB001B]" />
          <span className="-ml-1.5 size-3 rounded-full bg-[#F79E1B] mix-blend-multiply" />
        </span>
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn("inline-flex size-10 shrink-0 items-center justify-center rounded-lg px-0.5", className)}
      style={{ backgroundColor: s.bg, color: s.fg, boxShadow: s.ring ? `inset 0 0 0 1px ${s.ring}` : undefined }}
    >
      {brand === "mtn" ? (
        <span className="flex h-6 w-9 items-center justify-center rounded-[50%] border-2 border-black text-[10px] font-black leading-none">
          MTN
        </span>
      ) : (
        <span
          className={cn("leading-none", s.text.length > 5 ? "text-[9px]" : "text-[11px]")}
          style={{ fontWeight: Number(s.font ?? 800) }}
        >
          {s.text}
        </span>
      )}
    </span>
  );
}
