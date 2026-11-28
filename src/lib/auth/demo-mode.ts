// =============================================================================
// Kaabo - Demo Mode helpers (server-side)
//
// Quand aucune base de données n'est branchée (DATABASE_URL absent), les server actions doivent retomber
// gracieusement sur des réponses "mock success" plutôt que de planter avec
// `fetch failed`. Ce helper centralise la détection du mode démo.
// =============================================================================

export function isDemoMode(): boolean {
  // Sécurité : JAMAIS de mode démo en production. Si la config base venait
  // à manquer en prod, on ne doit pas retourner de faux succès silencieux —
  // mieux vaut une vraie erreur qu'une visite/contrat fantôme non persisté.
  if (process.env.NODE_ENV === "production") return false;
  return !process.env.DATABASE_URL;
}

export type DemoActionResult<T = unknown> =
  | { success: true; demo?: boolean; data?: T; message?: string }
  | { success: false; error: string };

/**
 * Retourne un résultat de succès en mode démo. À utiliser comme premier check
 * dans une server action :
 *
 *     if (isDemoMode()) return demoOk({ message: "Visite confirmée (démo)." });
 */
export function demoOk<T = undefined>(
  opts: { data?: T; message?: string } = {},
): DemoActionResult<T> {
  return {
    success: true,
    demo: true,
    ...(opts.data !== undefined ? { data: opts.data } : {}),
    ...(opts.message !== undefined ? { message: opts.message } : {}),
  };
}
