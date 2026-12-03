import { permanentRedirect } from "next/navigation";

// Lot 2, C1 (décision du fondateur) : un seul système de recherche.
// `/properties` redirige de façon permanente (308) vers `/search` en conservant
// ses paramètres. Les fiches `/properties/<id>` et `/properties/compare` ne
// sont pas concernées.
export default async function PropertiesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    if (Array.isArray(value)) value.forEach((v) => sp.append(key, v));
    else if (value !== undefined) sp.append(key, value);
  }
  const qs = sp.toString();
  permanentRedirect(qs ? `/search?${qs}` : "/search");
}
