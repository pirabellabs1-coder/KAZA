"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";

/** Tri des résultats : met à jour l'URL (et revient à la première page). */
export function SortSelect({
  value,
  options,
}: {
  value: string;
  options: { value: string; label: string }[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="sr-only">Trier les résultats</span>
      <select
        value={value}
        onChange={(e) => {
          const next = new URLSearchParams(searchParams.toString());
          if (e.target.value === "relevance") next.delete("sort");
          else next.set("sort", e.target.value);
          next.delete("page");
          const qs = next.toString();
          router.push(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
        }}
        className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm font-medium text-foreground hover:border-kaza-blue focus:border-kaza-blue focus:outline-none focus-visible:ring-2 focus-visible:ring-kaza-blue"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            Tri : {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}
