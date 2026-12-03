import "server-only";

import { readFileSync } from "node:fs";

import { Pool, type PoolClient } from "pg";

/**
 * Pool PostgreSQL unique pour tout le process (AWS RDS en production,
 * Postgres local en développement).
 *
 * Variables :
 *   DATABASE_URL        postgres://user:pass@host:5432/kaza   (obligatoire)
 *   DATABASE_SSL        "disable" | "require" | "verify" (défaut : verify si
 *                       DATABASE_SSL_CA est fourni, sinon disable)
 *   DATABASE_SSL_CA     chemin du bundle CA RDS (global-bundle.pem)
 *   DATABASE_POOL_MAX   nombre max de connexions (défaut 15)
 */

const globalForPool = globalThis as unknown as { __kazaPgPool?: Pool };

function sslConfig() {
  const mode = process.env.DATABASE_SSL;
  const caPath = process.env.DATABASE_SSL_CA;
  if (mode === "disable") return undefined;
  if (caPath) {
    return { rejectUnauthorized: true, ca: readFileSync(caPath, "utf8") };
  }
  if (mode === "require") return { rejectUnauthorized: false };
  return undefined;
}

export function isDatabaseConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL);
}

export function getPool(): Pool {
  if (globalForPool.__kazaPgPool) return globalForPool.__kazaPgPool;

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      "DATABASE_URL manquant : configurez la connexion PostgreSQL (RDS) dans l'environnement.",
    );
  }

  const pool = new Pool({
    connectionString,
    ssl: sslConfig(),
    max: Number(process.env.DATABASE_POOL_MAX ?? 15),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    // Horodatages renvoyés en UTC, comme sous Supabase.
    options: "-c TimeZone=UTC",
  });

  pool.on("error", (err) => {
    console.error("[db] erreur connexion inactive:", err.message);
  });

  globalForPool.__kazaPgPool = pool;
  return pool;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Queryable = Pick<PoolClient, "query">;

/**
 * Exécute `fn` dans une transaction.
 *
 * - mode "admin" : connexion propriétaire des tables → contourne le RLS
 *   (équivalent de la clé service_role Supabase).
 * - mode "user"  : `SET LOCAL ROLE authenticated` + sub Cognito injecté dans
 *   `request.jwt.claim.sub` → auth.uid() fonctionne et toutes les policies
 *   RLS s'appliquent. Sans utilisateur, auth.uid() vaut NULL (visiteur).
 */
export async function withTransaction<T>(
  mode: "admin" | "user",
  userId: string | null,
  fn: (q: Queryable) => Promise<T>,
): Promise<T> {
  const client = await getPool().connect();
  let broken = false;
  try {
    if (mode === "user") {
      const sub = userId && UUID_RE.test(userId) ? userId : "";
      // sub est validé (UUID) : interpolation sûre, un seul aller-retour.
      // Délai max par requête utilisateur : 8 s (comme le rôle Supabase).
      await client.query(
        `BEGIN; SET LOCAL ROLE authenticated; SET LOCAL statement_timeout = '8s'; SELECT set_config('request.jwt.claim.sub', '${sub}', true);`,
      );
    } else {
      await client.query("BEGIN; SET LOCAL statement_timeout = '60s';");
    }
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      broken = true; // connexion cassée : ne pas la remettre dans le pool
    }
    throw err;
  } finally {
    client.release(broken ? true : undefined);
  }
}
