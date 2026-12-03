import { AlertTriangle, CheckCircle2, Clock, Database, HardDrive, XCircle } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { OpsOverview } from "@/lib/ops/queries";

// Observabilité (Doc 1 § 18) : alertes, tâches planifiées, serveur, sauvegardes
// et erreurs. Données lues côté serveur (src/lib/ops/queries.ts).

const fmt = new Intl.DateTimeFormat("fr-FR", {
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Africa/Porto-Novo",
});
const when = (iso: string | null) => (iso ? fmt.format(new Date(iso)) : "jamais");

function StatusIcon({ ok }: { ok: boolean | null }) {
  if (ok === true) return <CheckCircle2 aria-label="Réussie" className="h-4 w-4 shrink-0 text-emerald-600" />;
  if (ok === false) return <XCircle aria-label="En échec" className="h-4 w-4 shrink-0 text-red-600" />;
  return <Clock aria-label="Aucune exécution" className="h-4 w-4 shrink-0 text-gray-400" />;
}

export function OpsPanels({ data }: { data: OpsOverview }) {
  const h = data.host;
  if (data.unavailable) {
    return (
      <Card className="rounded-2xl border-amber-200 bg-amber-50 shadow-sm" data-testid="ops-unavailable">
        <CardContent className="flex items-start gap-3 p-5 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" aria-hidden="true" />
          <p>
            Le suivi d&apos;exploitation est momentanément illisible (base injoignable ou migration absente).
            L&apos;état des alertes est inconnu : vérifiez le serveur selon la procédure d&apos;incident.
          </p>
        </CardContent>
      </Card>
    );
  }
  return (
    <div className="space-y-6">
      {/* Alertes */}
      <Card className="rounded-2xl border-gray-200/80 shadow-sm">
        <CardHeader>
          <CardTitle className="font-heading text-lg text-kaza-navy">Alertes d&apos;exploitation</CardTitle>
          <p className="text-sm text-muted-foreground">
            Évaluées toutes les 5 minutes.{" "}
            {data.notificationsConfigured
              ? "Les destinataires sont prévenus par e-mail."
              : "Notification par e-mail non configurée (OPS_ALERT_EMAILS et clé Resend) : consultez cette page."}
          </p>
        </CardHeader>
        <CardContent>
          {data.openAlerts.length === 0 ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <CheckCircle2 className="h-5 w-5 text-emerald-500" /> Aucune alerte ouverte.
            </p>
          ) : (
            <ul className="space-y-2" data-testid="ops-open-alerts">
              {data.openAlerts.map((a) => (
                <li
                  key={a.id}
                  className={`flex items-start gap-3 rounded-xl border p-3 ${
                    a.severity === "critical" ? "border-red-200 bg-red-50/70" : "border-amber-200 bg-amber-50/70"
                  }`}
                >
                  <AlertTriangle
                    className={`mt-0.5 h-4 w-4 shrink-0 ${a.severity === "critical" ? "text-red-600" : "text-amber-600"}`}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-kaza-navy">{a.title}</p>
                    <p className="text-xs text-muted-foreground">
                      Depuis {when(a.openedAt)} · vue {when(a.lastSeenAt)} ·{" "}
                      {a.notifiedAt ? `notifiée ${when(a.notifiedAt)}` : "non notifiée"}
                    </p>
                  </div>
                  <Badge variant="outline" className="shrink-0 text-xs">
                    {a.severity === "critical" ? "Critique" : "Attention"}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
          {data.recentResolved.length > 0 && (
            <details className="mt-4 text-sm">
              <summary className="cursor-pointer text-muted-foreground">Alertes résolues récemment</summary>
              <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                {data.recentResolved.map((a) => (
                  <li key={a.id}>
                    {a.title} — ouverte {when(a.openedAt)}, résolue {when(a.resolvedAt)}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </CardContent>
      </Card>

      {/* Tâches planifiées */}
      <Card className="rounded-2xl border-gray-200/80 shadow-sm">
        <CardHeader>
          <CardTitle className="font-heading text-lg text-kaza-navy">Tâches planifiées</CardTitle>
          <p className="text-sm text-muted-foreground">Dernière exécution de chaque tâche (heures du Bénin).</p>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-left text-sm">
            <thead className="text-xs uppercase text-muted-foreground">
              <tr>
                <th scope="col" className="py-2 pr-3 font-medium">Tâche</th>
                <th scope="col" className="py-2 pr-3 font-medium">Planification (UTC)</th>
                <th scope="col" className="py-2 pr-3 font-medium">Dernière exécution</th>
                <th scope="col" className="py-2 pr-3 font-medium">Dernier succès</th>
                <th scope="col" className="py-2 font-medium">Échecs 7 j</th>
              </tr>
            </thead>
            <tbody>
              {data.crons.map((c) => (
                <tr key={c.job} className="border-t border-gray-100 align-top">
                  <td className="py-2 pr-3">
                    <span className="flex items-center gap-2 font-medium text-kaza-navy">
                      <StatusIcon ok={c.lastOk} /> {c.label}
                    </span>
                    {c.lastOk === false && c.lastError && (
                      <span className="mt-0.5 block text-xs text-red-700">{c.lastError.slice(0, 160)}</span>
                    )}
                  </td>
                  <td className="py-2 pr-3 text-muted-foreground">{c.schedule}</td>
                  <td className="py-2 pr-3">
                    {when(c.lastStartedAt)}
                    {c.lastDurationMs !== null && (
                      <span className="text-xs text-muted-foreground"> · {(c.lastDurationMs / 1000).toFixed(1)} s</span>
                    )}
                  </td>
                  <td className="py-2 pr-3">{when(c.lastSuccessAt)}</td>
                  <td className="py-2">{c.failures7d}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Serveur */}
        <Card className="rounded-2xl border-gray-200/80 shadow-sm">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 font-heading text-lg text-kaza-navy">
              <HardDrive className="h-5 w-5" /> Serveur
            </CardTitle>
            <p className="text-sm text-muted-foreground">Dernière mesure : {when(h?.recordedAt ?? null)}</p>
          </CardHeader>
          <CardContent>
            {!h ? (
              <p className="text-sm text-muted-foreground">Aucune mesure reçue de la sonde du serveur.</p>
            ) : (
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div><dt className="text-muted-foreground">Disque utilisé</dt><dd className="font-semibold">{h.diskUsedPct ?? "—"} %</dd></div>
                <div><dt className="text-muted-foreground">Mémoire disponible</dt><dd className="font-semibold">{h.memAvailableMb ?? "—"} Mo</dd></div>
                <div><dt className="text-muted-foreground">Swap utilisé</dt><dd className="font-semibold">{h.swapUsedMb ?? "—"} Mo</dd></div>
                <div><dt className="text-muted-foreground">Charge (1 min)</dt><dd className="font-semibold">{h.load1 ?? "—"}</dd></div>
                <div><dt className="text-muted-foreground">Application</dt><dd className="font-semibold">{h.appHealthy ? "en bonne santé" : h.appHealthy === false ? "en défaut" : "—"}</dd></div>
                <div><dt className="text-muted-foreground">Proxy HTTPS</dt><dd className="font-semibold">{h.proxyRunning ? "actif" : h.proxyRunning === false ? "arrêté" : "—"}</dd></div>
              </dl>
            )}
          </CardContent>
        </Card>

        {/* Sauvegardes */}
        <Card className="rounded-2xl border-gray-200/80 shadow-sm">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 font-heading text-lg text-kaza-navy">
              <Database className="h-5 w-5" /> Sauvegardes
            </CardTitle>
            <p className="text-sm text-muted-foreground">Instantané chaque nuit (7 jours conservés), test de restauration chaque semaine.</p>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-3 text-sm">
              <div><dt className="text-muted-foreground">Dernier instantané</dt><dd className="font-semibold">{when(h?.backupLastAt ?? null)}</dd></div>
              <div>
                <dt className="text-muted-foreground">Dernier test de restauration</dt>
                <dd className="flex items-center gap-2 font-semibold">
                  <StatusIcon ok={h?.restoreTestOk ?? null} />
                  {when(h?.restoreTestAt ?? null)}
                  {h?.restoreTestOk === false ? " — en échec" : ""}
                </dd>
              </div>
            </dl>
          </CardContent>
        </Card>
      </div>

      {/* Erreurs */}
      <Card className="rounded-2xl border-gray-200/80 shadow-sm">
        <CardHeader>
          <CardTitle className="font-heading text-lg text-kaza-navy">Erreurs serveur</CardTitle>
          <p className="text-sm text-muted-foreground">{data.errors24h} erreur(s) ces dernières 24 heures (sans données personnelles).</p>
        </CardHeader>
        <CardContent>
          {data.recentErrors.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aucune erreur enregistrée.</p>
          ) : (
            <ul className="space-y-1 text-xs">
              {data.recentErrors.map((e, i) => (
                <li key={i} className="break-words">
                  <span className="text-muted-foreground">{when(e.occurredAt)}</span> · {e.method ?? ""} {e.route ?? "—"} ·{" "}
                  <span className="text-red-700">{e.message ?? ""}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
