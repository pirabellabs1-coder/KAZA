import "server-only";

import { CognitoAuth, cognitoAdmin, type CookieAdapter } from "@/lib/auth/cognito";

import { withTransaction } from "./pool";
import { QueryBuilder, RpcBuilder, type Runner } from "./query-builder";
import { createStorage } from "./storage";
import type { DbAuth, DbClient } from "./types";

/**
 * Client de données « administrateur » : connexion propriétaire des tables,
 * le RLS est contourné (équivalent de la clé service_role Supabase).
 *
 * À réserver aux webhooks de paiement, aux crons et aux opérations serveur
 * qui exigent des privilèges élevés. Ne jamais l'importer côté client.
 *
 *   const admin = createAdminClient()
 *   await admin.from("users").update({ is_verified: true }).eq("id", id)
 *   await admin.auth.admin.createUser({ email, password, user_metadata })
 */
export function createAdminClient(): DbClient {
  const run: Runner = (fn) => withTransaction("admin", null, fn);

  // Pas de session : getUser() renvoie null, comme un client service_role.
  const noCookies: CookieAdapter = { get: () => undefined, set: () => {}, delete: () => {} };
  const auth = Object.assign(new CognitoAuth(noCookies), { admin: cognitoAdmin }) as DbAuth;

  return {
    from: (table: string) => new QueryBuilder(run, table),
    rpc: (fn: string, args: Record<string, unknown> = {}) => new RpcBuilder(run, fn, args),
    auth,
    storage: createStorage(async () => null, true),
  };
}
