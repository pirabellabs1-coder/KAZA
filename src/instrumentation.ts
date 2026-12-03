import type { Instrumentation } from "next";

// Observabilité (Doc 1 § 18) : chaque erreur serveur rendue par Next (page,
// route, action) est comptée dans ops_app_errors, sans données personnelles.
// La surveillance alerte au-delà de 20 erreurs en 15 minutes.
export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const error = err as Error & { digest?: string };
  const { recordAppError } = await import("./lib/ops/app-errors");
  await recordAppError({
    message: `${error?.name ?? "Error"}: ${error?.message ?? String(err)}`,
    digest: error?.digest,
    route: context.routePath,
    routeType: context.routeType,
    method: request.method,
  });
};
