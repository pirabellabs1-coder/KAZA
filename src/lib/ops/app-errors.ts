// =============================================================================
// Observabilité — enregistrement des erreurs serveur (appelé par
// src/instrumentation.ts › onRequestError).
//
// Volontairement SANS import de @/lib/db/pool ni de « server-only » : ce module
// est chargé par l'instrumentation de Next, hors de la couche serveur React. On
// réutilise le pool déjà ouvert par l'application (globalThis.__kazaPgPool) ;
// s'il n'existe pas encore, l'erreur n'est que journalisée.
// Données : route (gabarit, pas l'URL réelle), méthode, type, empreinte et
// message nettoyé (scrubMessage). Jamais de corps, d'en-tête ni de paramètre.
// Plafond : 60 erreurs enregistrées par minute et par processus.
// =============================================================================

import { scrubMessage } from "./rules";

type MinimalPool = { query: (sql: string, params: unknown[]) => Promise<unknown> };

const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 60;
let windowStart = 0;
let windowCount = 0;

export async function recordAppError(input: {
  message: string;
  digest?: string;
  route?: string;
  routeType?: string;
  method?: string;
}): Promise<void> {
  const now = Date.now();
  if (now - windowStart > WINDOW_MS) {
    windowStart = now;
    windowCount = 0;
  }
  if (++windowCount > MAX_PER_WINDOW) return;
  const pool = (globalThis as { __kazaPgPool?: MinimalPool }).__kazaPgPool;
  if (!pool) return;
  try {
    await pool.query(
      `INSERT INTO public.ops_app_errors (route, route_type, method, digest, message) VALUES ($1, $2, $3, $4, $5)`,
      [
        (input.route ?? "").slice(0, 200) || null,
        (input.routeType ?? "").slice(0, 40) || null,
        (input.method ?? "").slice(0, 10) || null,
        (input.digest ?? "").slice(0, 100) || null,
        scrubMessage(input.message ?? ""),
      ],
    );
  } catch {
    // Jamais d'erreur en cascade depuis le suivi des erreurs.
  }
}
