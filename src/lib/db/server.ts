import "server-only";

import { cookies } from "next/headers";

import { CognitoAuth, type CookieAdapter, type CookieOptions } from "@/lib/auth/cognito";

import { withTransaction } from "./pool";
import { QueryBuilder, RpcBuilder, type Runner } from "./query-builder";
import { createStorage } from "./storage";
import type { DbAuth, DbClient } from "./types";

/**
 * Client de données lié à la session de l'utilisateur courant (cookies).
 *
 * À utiliser dans les Server Components, Server Actions et Route Handlers.
 * Chaque requête SQL s'exécute avec le rôle `authenticated` et le sub
 * Cognito de l'utilisateur : les policies RLS s'appliquent (comme le client
 * « anon key » de Supabase).
 *
 *   const db = await createClient()
 *   const { data: { user } } = await db.auth.getUser()
 *   const { data } = await db.from("properties").select("*").eq("owner_id", user.id)
 */
export async function createClient(): Promise<DbClient> {
  const store = await cookies();

  const adapter: CookieAdapter = {
    get: (name) => store.get(name)?.value,
    set: (name, value, options: CookieOptions) => {
      try {
        store.set(name, value, options);
      } catch {
        // Server Component : écriture de cookie impossible (le proxy s'en charge).
      }
    },
    delete: (name) => {
      try {
        store.delete(name);
      } catch {
        /* lecture seule */
      }
    },
  };

  const auth = new CognitoAuth(adapter);
  const resolveUserId = async () => (await auth.currentUser())?.id ?? null;

  const run: Runner = async (fn) => withTransaction("user", await resolveUserId(), fn);

  const adminGuard = new Proxy({} as DbAuth["admin"], {
    get() {
      throw new Error("auth.admin n'est disponible que sur le client admin (createAdminClient)");
    },
  });

  return {
    from: (table: string) => new QueryBuilder(run, table),
    rpc: (fn: string, args: Record<string, unknown> = {}) => new RpcBuilder(run, fn, args),
    auth: Object.assign(auth, { admin: adminGuard }) as DbAuth,
    storage: createStorage(resolveUserId, false),
  };
}
