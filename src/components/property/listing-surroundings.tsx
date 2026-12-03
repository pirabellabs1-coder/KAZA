import { Bus, GraduationCap, HeartPulse, Landmark, ShoppingBasket, Trees } from "lucide-react";

import { AreaMap } from "@/components/maps/area-map";
import { PropertyLocationMap } from "@/components/property/property-location-map";
import { CATEGORY_LABEL, getListingPlace, type PoiCategory } from "@/lib/geo/nearby";
import { ACCURACY_LABEL, type LocationAccuracy } from "@/lib/geo/public-location";

const ICON: Record<PoiCategory, typeof Bus> = {
  education: GraduationCap,
  sante: HeartPulse,
  commerce: ShoppingBasket,
  transport: Bus,
  services: Landmark,
  loisirs: Trees,
};

const ORDER: PoiCategory[] = ["education", "sante", "commerce", "transport", "services", "loisirs"];

function formatDistance(m: number): string {
  if (m < 1000) return `${Math.max(Math.round(m / 50) * 50, 50)} m`;
  return `${(m / 1000).toFixed(1).replace(".", ",")} km`;
}

/**
 * Emplacement et environnement d'une annonce (composant serveur).
 *  - carte réelle du secteur : zone approximative, ou point exact si le
 *    propriétaire l'a autorisé ;
 *  - lieux proches issus d'OpenStreetMap, avec distances à vol d'oiseau.
 * Sans position enregistrée, on retombe sur la carte du quartier par adresse.
 */
export async function ListingSurroundings({
  propertyId,
  address,
}: {
  propertyId: string;
  /** Adresse publique (« Quartier, Ville »). */
  address: string;
}) {
  const place = await getListingPlace(propertyId);
  const point = place?.point ?? null;

  if (!point) {
    return (
      <div>
        <PropertyLocationMap address={address} />
        <p className="mt-2 text-xs text-muted-foreground">
          Le propriétaire n&apos;a pas encore placé ce logement sur la carte : seul le quartier est indiqué.
        </p>
      </div>
    );
  }

  const pois = place?.pois ?? [];
  const groups = ORDER.map((category) => ({
    category,
    items: pois.filter((p) => p.category === category),
  })).filter((g) => g.items.length > 0);
  const accuracy = place?.accuracy as LocationAccuracy | null;
  const from = point.exact ? "le logement" : "le centre de la zone affichée";

  return (
    <div className="space-y-6">
      <div>
        <AreaMap
          lat={point.lat}
          lng={point.lng}
          exact={point.exact}
          radiusM={point.radiusM}
          pois={pois.map((p) => ({
            category: p.category,
            name: p.name || p.kind,
            lat: p.lat,
            lng: p.lng,
            distanceM: p.distance_m,
          }))}
        />
        {accuracy && ACCURACY_LABEL[accuracy] && (
          <p className="mt-1 text-xs text-muted-foreground">Fiabilité de la position : {ACCURACY_LABEL[accuracy]}.</p>
        )}
        {/* Itinéraire : calculé par OpenStreetMap (modes et couverture sous sa
            responsabilité). Kaabo n'affiche aucun temps de trajet. */}
        <p className="mt-1 text-xs text-muted-foreground">
          <a
            href={`https://www.openstreetmap.org/directions?route=%3B${point.lat}%2C${point.lng}#map=15/${point.lat}/${point.lng}`}
            target="_blank"
            rel="noopener noreferrer"
            className="font-semibold text-kaza-blue hover:underline"
            data-testid="directions-link"
          >
            Préparer l&apos;itinéraire sur OpenStreetMap
          </a>
          {point.exact
            ? " (jusqu'au logement)."
            : " (jusqu'au centre de la zone affichée : l'adresse exacte est communiquée par le propriétaire)."}
        </p>
      </div>

      {groups.length > 0 && (
        <section aria-labelledby="autour-titre">
          <h3 id="autour-titre" className="text-base font-semibold">
            Autour de ce logement
          </h3>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            {groups.map(({ category, items }) => {
              const Icon = ICON[category];
              return (
                <div key={category} className="rounded-xl border bg-white p-4">
                  <p className="flex items-center gap-2 text-sm font-semibold text-kaza-navy">
                    <Icon className="size-4 text-kaza-blue" aria-hidden />
                    {CATEGORY_LABEL[category]}
                  </p>
                  <ul className="mt-2 space-y-1.5">
                    {items.map((p, i) => (
                      <li key={`${p.kind}-${p.name}-${i}`} className="flex items-baseline justify-between gap-3 text-sm">
                        <span className="min-w-0">
                          <span className="text-foreground">{p.name || p.kind}</span>
                          {p.name && <span className="text-muted-foreground"> · {p.kind}</span>}
                        </span>
                        <span className="shrink-0 font-medium tabular-nums text-muted-foreground">
                          {formatDistance(p.distance_m)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            Distances à vol d&apos;oiseau depuis {from}, arrondies : le trajet réel est plus long. Lieux issus
            d&apos;OpenStreetMap
            {place?.poisFetchedAt &&
              `, relevés le ${new Date(place.poisFetchedAt).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" })}`}
            . La liste peut être incomplète : un lieu absent de cette base n&apos;apparaît pas ici.
          </p>
        </section>
      )}
    </div>
  );
}
