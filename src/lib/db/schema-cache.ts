import type { Queryable } from "./pool";

/**
 * Métadonnées du schéma `public` lues dans pg_catalog, mises en cache pour la
 * durée de vie du process : clés étrangères (pour les relations embarquées
 * façon PostgREST), types de colonnes (pour sérialiser json/jsonb) et
 * signature des fonctions (pour rpc).
 */

export interface ForeignKey {
  name: string;
  table: string; // table qui porte la FK
  columns: string[];
  refTable: string;
  refColumns: string[];
  /** Les colonnes de la FK forment une contrainte unique/PK (relation 1-1). */
  unique: boolean;
}

export interface FunctionInfo {
  returnsSet: boolean;
  returnsVoid: boolean;
  returnsRow: boolean;
}

export interface SchemaCache {
  foreignKeys: ForeignKey[];
  /** table → colonnes de la clé primaire */
  primaryKeys: Map<string, string[]>;
  /** table → colonne → type (format_type) */
  columns: Map<string, Map<string, string>>;
  functions: Map<string, FunctionInfo>;
}

let cachePromise: Promise<SchemaCache> | null = null;

export function getSchemaCache(q: Queryable): Promise<SchemaCache> {
  if (!cachePromise) {
    cachePromise = loadSchema(q).catch((err) => {
      cachePromise = null; // nouvelle tentative au prochain appel
      throw err;
    });
  }
  return cachePromise;
}

async function loadSchema(q: Queryable): Promise<SchemaCache> {
  const fkRes = await q.query<{
    name: string;
    table: string;
    columns: string[];
    ref_table: string;
    ref_columns: string[];
    is_unique: boolean;
  }>(`
    SELECT con.conname AS name,
           cl.relname AS table,
           ARRAY(SELECT a.attname FROM unnest(con.conkey) WITH ORDINALITY k(n, i)
                 JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.n
                 ORDER BY k.i)::text[] AS columns,
           fcl.relname AS ref_table,
           ARRAY(SELECT a.attname FROM unnest(con.confkey) WITH ORDINALITY k(n, i)
                 JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.n
                 ORDER BY k.i)::text[] AS ref_columns,
           EXISTS (
             SELECT 1 FROM pg_index ix
             WHERE ix.indrelid = con.conrelid
               AND ix.indisunique
               AND (SELECT array_agg(x ORDER BY x) FROM unnest(ix.indkey::int2[]) x)
                 = (SELECT array_agg(x ORDER BY x) FROM unnest(con.conkey) x)
           ) AS is_unique
      FROM pg_constraint con
      JOIN pg_class cl  ON cl.oid  = con.conrelid
      JOIN pg_class fcl ON fcl.oid = con.confrelid
      JOIN pg_namespace n  ON n.oid  = cl.relnamespace
      JOIN pg_namespace fn ON fn.oid = fcl.relnamespace
     WHERE con.contype = 'f' AND n.nspname = 'public' AND fn.nspname = 'public'
     ORDER BY con.conname
  `);

  const colRes = await q.query<{ table: string; column: string; type: string }>(`
    SELECT c.relname AS table, a.attname AS column,
           format_type(a.atttypid, a.atttypmod) AS type
      FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND a.attnum > 0 AND NOT a.attisdropped
       AND c.relkind IN ('r', 'v', 'm', 'p')
  `);

  const fnRes = await q.query<{
    name: string;
    returns_set: boolean;
    returns_void: boolean;
    returns_row: boolean;
  }>(`
    SELECT p.proname AS name,
           p.proretset AS returns_set,
           (p.prorettype = 'void'::regtype) AS returns_void,
           (t.typtype = 'c' OR p.prorettype = 'record'::regtype) AS returns_row
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      JOIN pg_type t ON t.oid = p.prorettype
     WHERE n.nspname = 'public'
  `);

  const pkRes = await q.query<{ table: string; columns: string[] }>(`
    SELECT cl.relname AS table,
           ARRAY(SELECT a.attname FROM unnest(con.conkey) WITH ORDINALITY k(n, i)
                 JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.n
                 ORDER BY k.i)::text[] AS columns
      FROM pg_constraint con
      JOIN pg_class cl ON cl.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = cl.relnamespace
     WHERE con.contype = 'p' AND n.nspname = 'public'
  `);
  const primaryKeys = new Map<string, string[]>();
  for (const r of pkRes.rows) primaryKeys.set(r.table, r.columns);

  const columns = new Map<string, Map<string, string>>();
  for (const r of colRes.rows) {
    let m = columns.get(r.table);
    if (!m) columns.set(r.table, (m = new Map()));
    m.set(r.column, r.type);
  }

  const functions = new Map<string, FunctionInfo>();
  for (const r of fnRes.rows) {
    functions.set(r.name, {
      returnsSet: r.returns_set,
      returnsVoid: r.returns_void,
      returnsRow: r.returns_row,
    });
  }

  return {
    foreignKeys: fkRes.rows.map((r) => ({
      name: r.name,
      table: r.table,
      columns: r.columns,
      refTable: r.ref_table,
      refColumns: r.ref_columns,
      unique: r.is_unique,
    })),
    primaryKeys,
    columns,
    functions,
  };
}

/** Pour les tests : force le rechargement du schéma. */
export function resetSchemaCache(): void {
  cachePromise = null;
}
