/* eslint-disable @typescript-eslint/no-explicit-any -- compatibilité supabase-js : les lignes ne sont pas typées par schéma (comme le client non typé d'origine). */
/**
 * Constructeur de requêtes compatible supabase-js (sous-ensemble utilisé par
 * KAZA), qui compile vers du SQL PostgreSQL exécuté via node-postgres.
 *
 * Comportement aligné sur PostgREST :
 *   - le résultat est construit en JSON par Postgres (json_agg/row_to_json),
 *     d'où des nombres JSON pour numeric/bigint et des dates ISO 8601 ;
 *   - relations embarquées via les clés étrangères (`alias:table!hint!inner(...)`),
 *     filtres sur colonnes embarquées (`rental.property.owner_id`) ;
 *   - `{ data, error, count, status }` ; jamais d'exception (sauf throwOnError) ;
 *   - `single()` sans ligne / plusieurs lignes → erreur PGRST116.
 *
 * Toutes les valeurs passent en paramètres ($n) ; les identifiants (tables,
 * colonnes) sont validés par expression régulière puis entre guillemets.
 */

import {
  type Filter,
  type FilterOp,
  type SelectItem,
  normalizeOp,
  parseFilterValue,
  parseLogicTree,
  parseSelect,
  splitTopLevel,
} from "./postgrest-parse";
import type { Queryable } from "./pool";
import { type SchemaCache, getSchemaCache } from "./schema-cache";

// ---------------------------------------------------------------------------
// Types publics
// ---------------------------------------------------------------------------

export interface DbError {
  message: string;
  code: string;
  details: string | null;
  hint: string | null;
}

export interface DbSuccess<T> {
  data: T;
  error: null;
  count: number | null;
  status: number;
  statusText: string;
}

export interface DbFailure {
  data: null;
  error: DbError;
  count: null;
  status: number;
  statusText: string;
}

/** Même forme que PostgrestResponse : `if (error) return; data.map(...)` rétrécit le type. */
export type DbResponse<T = any> = DbSuccess<T> | DbFailure;

export type Runner = <T>(fn: (q: Queryable) => Promise<T>) => Promise<T>;

// ---------------------------------------------------------------------------
// Compilation SQL
// ---------------------------------------------------------------------------

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function quoteIdent(name: string): string {
  if (!IDENT.test(name)) throw new Error(`Identifiant SQL invalide : "${name}"`);
  return `"${name}"`;
}

class Params {
  values: unknown[] = [];
  push(v: unknown): string {
    this.values.push(v);
    return `$${this.values.length}`;
  }
}

interface OrderSpec {
  column: string;
  ascending: boolean;
  nullsFirst?: boolean;
  referencedTable?: string;
}

/** Nœud embarqué enrichi (filtres et tris propres à la relation). */
type EmbedNode = Extract<SelectItem, { kind: "embed" }> & {
  filters?: Filter[];
  orders?: OrderSpec[];
};

interface CompileCtx {
  cache: SchemaCache;
  params: Params;
  aliasCounter: number;
}

function nextAlias(ctx: CompileCtx): string {
  ctx.aliasCounter += 1;
  return `t${ctx.aliasCounter}`;
}

function isJsonType(type: string | undefined): boolean {
  return type === "json" || type === "jsonb";
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return (
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    !(v instanceof Date) &&
    !(typeof Buffer !== "undefined" && Buffer.isBuffer(v))
  );
}

/** Sérialise une valeur JS selon le type de la colonne cible. */
function serializeValue(value: unknown, columnType: string | undefined): unknown {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  if (isJsonType(columnType)) return JSON.stringify(value);
  if (isPlainObject(value)) return JSON.stringify(value);
  // Tableau d'objets : forcément du JSON (un tableau Postgres text[] ne
  // contient que des scalaires), même si le type de colonne est inconnu.
  if (Array.isArray(value) && value.some((v) => isPlainObject(v) || Array.isArray(v))) {
    return JSON.stringify(value);
  }
  return value;
}

function columnType(cache: SchemaCache, table: string, column: string): string | undefined {
  return cache.columns.get(table)?.get(column);
}

interface Relationship {
  table: string;
  many: boolean;
  /** condition de jointure entre l'alias parent et l'alias enfant */
  join: (parentAlias: string, childAlias: string) => string;
}

function relError(message: string, code: string): Error {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

export function resolveRelationship(
  cache: SchemaCache,
  parentTable: string,
  node: { relation: string; hint?: string },
): Relationship {
  const { relation, hint } = node;
  const matchesHint = (fkName: string, cols: string[]) =>
    !hint || fkName === hint || cols.includes(hint);

  type Candidate = { kind: "m2o" | "o2m"; fk: SchemaCache["foreignKeys"][number] };
  const candidates: Candidate[] = [];
  for (const fk of cache.foreignKeys) {
    if (fk.table === parentTable && fk.refTable === relation && matchesHint(fk.name, fk.columns)) {
      candidates.push({ kind: "m2o", fk });
    }
    if (fk.table === relation && fk.refTable === parentTable && matchesHint(fk.name, fk.columns)) {
      candidates.push({ kind: "o2m", fk });
    }
  }
  // Auto-référence avec indice de colonne : la FK portée par le parent prime.
  const unique = candidates.length > 1 && hint
    ? candidates.filter((c) => c.kind === "m2o")
    : candidates;
  const chosen = unique.length === 1 ? unique : candidates;

  if (chosen.length === 0) {
    throw relError(
      `Could not find a relationship between '${parentTable}' and '${relation}' in the schema cache`,
      "PGRST200",
    );
  }
  if (chosen.length > 1) {
    throw relError(
      `Could not embed because more than one relationship was found for '${parentTable}' and '${relation}'`,
      "PGRST201",
    );
  }
  const { kind, fk } = chosen[0];
  if (kind === "m2o") {
    return {
      table: relation,
      many: false,
      join: (p, c) =>
        fk.columns
          .map((col, i) => `${c}.${quoteIdent(fk.refColumns[i])} = ${p}.${quoteIdent(col)}`)
          .join(" AND "),
    };
  }
  return {
    table: relation,
    many: !fk.unique,
    join: (p, c) =>
      fk.columns
        .map((col, i) => `${c}.${quoteIdent(col)} = ${p}.${quoteIdent(fk.refColumns[i])}`)
        .join(" AND "),
  };
}

const SQL_OPS: Record<Exclude<FilterOp, "is" | "in" | "cs" | "cd">, string> = {
  eq: "=",
  neq: "<>",
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
  like: "LIKE",
  ilike: "ILIKE",
};

function compileFilter(
  f: Filter,
  table: string,
  alias: string,
  ctx: CompileCtx,
): string {
  if (f.type === "group") {
    if (f.items.length === 0) return f.mode === "and" ? "TRUE" : "FALSE";
    const joined = f.items
      .map((i) => compileFilter(i, table, alias, ctx))
      .join(f.mode === "and" ? " AND " : " OR ");
    return f.negate ? `NOT (${joined})` : `(${joined})`;
  }

  if (f.column.includes(".")) {
    throw relError(
      `Filtre sur relation non résolu : "${f.column}" (la relation doit figurer dans select())`,
      "PGRST100",
    );
  }
  // Chemin JSON PostgREST : "metadata->>offer_id", "settings->public->>slug"
  const jsonPath = /^([A-Za-z_][A-Za-z0-9_]*)((?:->>?[A-Za-z0-9_]+)+)$/.exec(f.column);
  const baseColumn = jsonPath ? jsonPath[1] : f.column;
  let col = `${alias}.${quoteIdent(baseColumn)}`;
  if (jsonPath) {
    for (const [, arrow, key] of jsonPath[2].matchAll(/(->>?)([A-Za-z0-9_]+)/g)) {
      col += `${arrow}'${key}'`;
    }
  }
  const type = jsonPath ? (jsonPath[2].includes("->>") ? "text" : "jsonb") : columnType(ctx.cache, table, f.column);
  let sql: string;
  switch (f.op) {
    case "is":
      sql =
        f.value === null
          ? `${col} IS NULL`
          : f.value === true
            ? `${col} IS TRUE`
            : `${col} IS FALSE`;
      break;
    case "in": {
      const arr = Array.isArray(f.value) ? f.value : [f.value];
      sql = arr.length === 0 ? "FALSE" : `${col} = ANY(${ctx.params.push(arr.map((v) => serializeValue(v, undefined)))})`;
      break;
    }
    case "cs":
    case "cd": {
      const op = f.op === "cs" ? "@>" : "<@";
      if (isJsonType(type)) {
        sql = `${col} ${op} ${ctx.params.push(JSON.stringify(f.value))}::jsonb`;
      } else {
        sql = `${col} ${op} ${ctx.params.push(f.value)}`;
      }
      break;
    }
    default:
      sql = `${col} ${SQL_OPS[f.op]} ${ctx.params.push(serializeValue(f.value, type))}`;
  }
  return f.negate ? `NOT (${sql})` : sql;
}

/** Rattache les filtres « relation.colonne » aux nœuds embarqués concernés. */
function distributeFilters(items: SelectItem[], filters: Filter[]): Filter[] {
  const root: Filter[] = [];
  for (const f of filters) {
    if (f.type === "cond" && f.column.includes(".")) {
      const segments = f.column.split(".");
      const colName = segments.pop()!;
      let level: SelectItem[] = items;
      let node: EmbedNode | undefined;
      for (const seg of segments) {
        node = level.find(
          (i): i is EmbedNode =>
            i.kind === "embed" && (i.alias === seg || i.relation === seg),
        );
        if (!node) break;
        level = node.children;
      }
      if (node) {
        (node.filters ??= []).push({ ...f, column: colName });
        continue;
      }
    }
    root.push(f);
  }
  return root;
}

function compileOrder(orders: OrderSpec[], alias: string): string {
  if (orders.length === 0) return "";
  return (
    " ORDER BY " +
    orders
      .map((o) => {
        let s = `${alias}.${quoteIdent(o.column)} ${o.ascending ? "ASC" : "DESC"}`;
        if (o.nullsFirst !== undefined) s += o.nullsFirst ? " NULLS FIRST" : " NULLS LAST";
        return s;
      })
      .join(", ")
  );
}

/**
 * Compile une liste de sélection pour `table` aliasée `alias`.
 * Renvoie les expressions SELECT et les conditions EXISTS issues des `!inner`.
 */
function compileItems(
  items: SelectItem[],
  table: string,
  alias: string,
  ctx: CompileCtx,
): { list: string[]; innerConds: string[] } {
  const list: string[] = [];
  const innerConds: string[] = [];

  for (const item of items) {
    if (item.kind === "star") {
      list.push(`${alias}.*`);
      continue;
    }
    if (item.kind === "column") {
      const cast = item.cast ? `::${item.cast}` : "";
      list.push(`${alias}.${quoteIdent(item.name)}${cast} AS ${quoteIdent(item.alias)}`);
      continue;
    }

    const node = item as EmbedNode;
    const rel = resolveRelationship(ctx.cache, table, node);

    // Sous-requête de valeur (objet ou tableau JSON)
    const ca = nextAlias(ctx);
    const sub = compileItems(node.children, rel.table, ca, ctx);
    const conds = [
      rel.join(alias, ca),
      ...(node.filters ?? []).map((f) => compileFilter(f, rel.table, ca, ctx)),
      ...sub.innerConds,
    ];
    const from = `FROM public.${quoteIdent(rel.table)} ${ca} WHERE ${conds.join(" AND ")}`;
    const e = `_e${ctx.aliasCounter}`;
    if (rel.many) {
      list.push(
        `(SELECT coalesce(json_agg(${e}), '[]'::json) FROM (SELECT ${sub.list.join(", ")} ${from}${compileOrder(node.orders ?? [], ca)}) ${e}) AS ${quoteIdent(node.alias)}`,
      );
    } else {
      list.push(
        `(SELECT row_to_json(${e}) FROM (SELECT ${sub.list.join(", ")} ${from} LIMIT 1) ${e}) AS ${quoteIdent(node.alias)}`,
      );
    }

    // !inner : le parent n'est conservé que si la relation (filtrée) existe.
    if (node.inner) {
      const xa = nextAlias(ctx);
      const nestedInner = innerConditionsOnly(node.children, rel.table, xa, ctx);
      const xconds = [
        rel.join(alias, xa),
        ...(node.filters ?? []).map((f) => compileFilter(f, rel.table, xa, ctx)),
        ...nestedInner,
      ];
      innerConds.push(
        `EXISTS (SELECT 1 FROM public.${quoteIdent(rel.table)} ${xa} WHERE ${xconds.join(" AND ")})`,
      );
    }
  }

  return { list, innerConds };
}

/** Conditions EXISTS des `!inner` imbriqués, sans générer de colonnes. */
function innerConditionsOnly(
  items: SelectItem[],
  table: string,
  alias: string,
  ctx: CompileCtx,
): string[] {
  const out: string[] = [];
  for (const item of items) {
    if (item.kind !== "embed" || !item.inner) continue;
    const node = item as EmbedNode;
    const rel = resolveRelationship(ctx.cache, table, node);
    const xa = nextAlias(ctx);
    const conds = [
      rel.join(alias, xa),
      ...(node.filters ?? []).map((f) => compileFilter(f, rel.table, xa, ctx)),
      ...innerConditionsOnly(node.children, rel.table, xa, ctx),
    ];
    out.push(`EXISTS (SELECT 1 FROM public.${quoteIdent(rel.table)} ${xa} WHERE ${conds.join(" AND ")})`);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------

type Action = "select" | "insert" | "update" | "upsert" | "delete";

interface WriteOptions {
  onConflict?: string;
  ignoreDuplicates?: boolean;
}

const PGRST116 = "JSON object requested, multiple (or no) rows returned";

export function toDbError(err: unknown): DbError {
  if (err && typeof err === "object") {
    const e = err as {
      message?: string;
      code?: string;
      detail?: string;
      details?: string;
      hint?: string;
    };
    return {
      message: e.message ?? String(err),
      code: e.code ?? "PGRST000",
      details: e.detail ?? e.details ?? null,
      hint: e.hint ?? null,
    };
  }
  return { message: String(err), code: "PGRST000", details: null, hint: null };
}

/**
 * `Row` : type d'une ligne ; `Result` : type de `data` en cas de succès
 * (`Row[]` par défaut, `Row` après single(), `Row | null` après maybeSingle()).
 */
export class QueryBuilder<Row = any, Result = Row[]> implements PromiseLike<DbResponse<Result>> {
  private action: Action = "select";
  private selectStr: string | null = null;
  private returning = false;
  private countMode: "exact" | null = null;
  private head = false;
  private filters: Filter[] = [];
  private orders: OrderSpec[] = [];
  private limitN: number | null = null;
  private offsetN: number | null = null;
  private singleMode: "single" | "maybe" | null = null;
  private values: Record<string, unknown>[] = [];
  private writeOpts: WriteOptions = {};
  private shouldThrow = false;

  constructor(
    private readonly run: Runner,
    private readonly table: string,
  ) {
    quoteIdent(table);
  }

  // -- Actions --------------------------------------------------------------

  select(columns?: string, options?: { count?: "exact" | "planned" | "estimated"; head?: boolean }): this {
    if (this.action === "select") {
      this.selectStr = columns ?? "*";
      if (options?.count) this.countMode = "exact";
      if (options?.head) this.head = true;
    } else {
      // .insert(...).select(...) : renvoyer les lignes écrites
      this.returning = true;
      this.selectStr = columns ?? "*";
    }
    return this;
  }

  insert(values: Record<string, unknown> | Record<string, unknown>[], options?: WriteOptions): this {
    this.action = "insert";
    this.values = Array.isArray(values) ? values : [values];
    this.writeOpts = options ?? {};
    return this;
  }

  upsert(values: Record<string, unknown> | Record<string, unknown>[], options?: WriteOptions): this {
    this.action = "upsert";
    this.values = Array.isArray(values) ? values : [values];
    this.writeOpts = options ?? {};
    return this;
  }

  update(values: Record<string, unknown>): this {
    this.action = "update";
    this.values = [values];
    return this;
  }

  delete(): this {
    this.action = "delete";
    return this;
  }

  // -- Filtres --------------------------------------------------------------

  private cond(column: string, op: FilterOp, value: unknown, negate = false): this {
    this.filters.push({ type: "cond", column, op, value, negate });
    return this;
  }

  eq(column: string, value: unknown): this { return this.cond(column, "eq", value); }
  neq(column: string, value: unknown): this { return this.cond(column, "neq", value); }
  gt(column: string, value: unknown): this { return this.cond(column, "gt", value); }
  gte(column: string, value: unknown): this { return this.cond(column, "gte", value); }
  lt(column: string, value: unknown): this { return this.cond(column, "lt", value); }
  lte(column: string, value: unknown): this { return this.cond(column, "lte", value); }
  like(column: string, pattern: string): this { return this.cond(column, "like", pattern); }
  ilike(column: string, pattern: string): this { return this.cond(column, "ilike", pattern); }
  is(column: string, value: null | boolean): this { return this.cond(column, "is", value); }
  in(column: string, values: readonly unknown[]): this { return this.cond(column, "in", [...values]); }
  contains(column: string, value: unknown): this { return this.cond(column, "cs", value); }
  containedBy(column: string, value: unknown): this { return this.cond(column, "cd", value); }

  match(query: Record<string, unknown>): this {
    for (const [k, v] of Object.entries(query)) this.eq(k, v);
    return this;
  }

  not(column: string, operator: string, value: unknown): this {
    const op = normalizeOp(operator);
    const v = typeof value === "string" && (op === "in" || op === "is" || op === "cs" || op === "cd")
      ? parseFilterValue(op, value)
      : value;
    return this.cond(column, op, v, true);
  }

  filter(column: string, operator: string, value: unknown): this {
    let negate = false;
    let opStr = operator;
    if (opStr.startsWith("not.")) {
      negate = true;
      opStr = opStr.slice(4);
    }
    const op = normalizeOp(opStr);
    const v = typeof value === "string" ? parseFilterValue(op, value) : value;
    return this.cond(column, op, v, negate);
  }

  or(filters: string, options?: { referencedTable?: string; foreignTable?: string }): this {
    if (options?.referencedTable || options?.foreignTable) {
      throw new Error("or() avec referencedTable n'est pas supporté");
    }
    this.filters.push(parseLogicTree(filters, "or"));
    return this;
  }

  // -- Modificateurs --------------------------------------------------------

  order(
    column: string,
    options?: { ascending?: boolean; nullsFirst?: boolean; referencedTable?: string; foreignTable?: string },
  ): this {
    this.orders.push({
      column,
      ascending: options?.ascending ?? true,
      nullsFirst: options?.nullsFirst,
      referencedTable: options?.referencedTable ?? options?.foreignTable,
    });
    return this;
  }

  limit(count: number): this {
    this.limitN = count;
    return this;
  }

  range(from: number, to: number): this {
    this.offsetN = from;
    this.limitN = to - from + 1;
    return this;
  }

  single(): QueryBuilder<Row, Row> {
    this.singleMode = "single";
    return this as unknown as QueryBuilder<Row, Row>;
  }

  maybeSingle(): QueryBuilder<Row, Row | null> {
    this.singleMode = "maybe";
    return this as unknown as QueryBuilder<Row, Row | null>;
  }

  throwOnError(): this {
    this.shouldThrow = true;
    return this;
  }

  /** Typage seulement (compat supabase-js). */
  returns<U>(): QueryBuilder<Row, U> {
    return this as unknown as QueryBuilder<Row, U>;
  }

  abortSignal(_signal: AbortSignal): this {
    return this;
  }

  // -- Compilation ----------------------------------------------------------

  /** Exposé pour les tests : SQL + paramètres sans exécution. */
  compile(cache: SchemaCache): {
    dataSql: string | null;
    countSql: string | null;
    params: unknown[];
    countParams?: unknown[];
  } {
    const ctx: CompileCtx = { cache, params: new Params(), aliasCounter: 0 };
    const t = quoteIdent(this.table);
    const items = parseSelect(this.selectStr ?? "*");

    // Tris sur tables référencées → nœuds embarqués
    const rootOrders: OrderSpec[] = [];
    for (const o of this.orders) {
      if (o.referencedTable) {
        const node = items.find(
          (i): i is EmbedNode => i.kind === "embed" && (i.alias === o.referencedTable || i.relation === o.referencedTable),
        );
        if (node) (node.orders ??= []).push(o);
        continue;
      }
      rootOrders.push(o);
    }

    const rootFilters = distributeFilters(items, this.filters);

    if (this.action === "select") {
      const sel = compileItems(items, this.table, "t0", ctx);
      const where = [...rootFilters.map((f) => compileFilter(f, this.table, "t0", ctx)), ...sel.innerConds];
      const whereSql = where.length ? ` WHERE ${where.join(" AND ")}` : "";
      let tail = compileOrder(rootOrders, "t0");
      if (this.limitN !== null) tail += ` LIMIT ${Math.max(0, Math.floor(this.limitN))}`;
      if (this.offsetN !== null) tail += ` OFFSET ${Math.max(0, Math.floor(this.offsetN))}`;

      const dataSql = this.head
        ? null
        : `SELECT coalesce(json_agg(_r), '[]'::json) AS data FROM (SELECT ${sel.list.join(", ")} FROM public.${t} t0${whereSql}${tail}) _r`;

      // Le comptage est compilé à part (numérotation $n indépendante).
      let countSql: string | null = null;
      let countParams: unknown[] = [];
      if (this.countMode) {
        const cctx: CompileCtx = { cache, params: new Params(), aliasCounter: 0 };
        const cwhere = [
          ...rootFilters.map((f) => compileFilter(f, this.table, "t0", cctx)),
          ...innerConditionsOnly(items, this.table, "t0", cctx),
        ];
        countSql = `SELECT count(*)::int AS count FROM public.${t} t0${cwhere.length ? ` WHERE ${cwhere.join(" AND ")}` : ""}`;
        countParams = cctx.params.values;
      }
      return { dataSql, countSql, params: ctx.params.values, countParams };
    }

    // Écritures
    let writeSql: string;
    if (this.action === "insert" || this.action === "upsert") {
      const cols = Array.from(new Set(this.values.flatMap((v) => Object.keys(v))));
      if (cols.length === 0) {
        writeSql = `INSERT INTO public.${t} AS t0 DEFAULT VALUES`;
      } else {
        const rows = this.values.map(
          (row) =>
            "(" +
            cols
              .map((c) =>
                Object.prototype.hasOwnProperty.call(row, c) && row[c] !== undefined
                  ? ctx.params.push(serializeValue(row[c], columnType(cache, this.table, c)))
                  : "DEFAULT",
              )
              .join(", ") +
            ")",
        );
        writeSql = `INSERT INTO public.${t} AS t0 (${cols.map(quoteIdent).join(", ")}) VALUES ${rows.join(", ")}`;
        if (this.action === "upsert") {
          const conflict = this.writeOpts.onConflict
            ? splitTopLevel(this.writeOpts.onConflict).map((c) => c.trim())
            : cache.primaryKeys.get(this.table) ?? ["id"];
          if (this.writeOpts.ignoreDuplicates) {
            writeSql += ` ON CONFLICT (${conflict.map(quoteIdent).join(", ")}) DO NOTHING`;
          } else {
            const updatable = cols.filter((c) => !conflict.includes(c));
            const setCols = updatable.length ? updatable : [conflict[0]];
            writeSql += ` ON CONFLICT (${conflict.map(quoteIdent).join(", ")}) DO UPDATE SET ${setCols
              .map((c) => `${quoteIdent(c)} = EXCLUDED.${quoteIdent(c)}`)
              .join(", ")}`;
          }
        } else if (this.writeOpts.ignoreDuplicates) {
          writeSql += " ON CONFLICT DO NOTHING";
        }
      }
    } else {
      const where = rootFilters.map((f) => compileFilter(f, this.table, "t0", ctx));
      // Garde-fou (équivalent pg-safeupdate) : jamais d'UPDATE/DELETE sur
      // toute une table par oubli de filtre.
      if (where.length === 0) {
        throw relError(`${this.action}() sans filtre refusé sur "${this.table}"`, "21000");
      }
      const whereSql = ` WHERE ${where.join(" AND ")}`;
      if (this.action === "update") {
        const entries = Object.entries(this.values[0] ?? {}).filter(([, v]) => v !== undefined);
        if (entries.length === 0) throw relError("update() sans colonne", "PGRST000");
        const sets = entries
          .map(([c, v]) => `${quoteIdent(c)} = ${ctx.params.push(serializeValue(v, columnType(cache, this.table, c)))}`)
          .join(", ");
        writeSql = `UPDATE public.${t} AS t0 SET ${sets}${whereSql}`;
      } else {
        writeSql = `DELETE FROM public.${t} AS t0${whereSql}`;
      }
    }

    if (!this.returning) {
      return { dataSql: writeSql, countSql: null, params: ctx.params.values };
    }
    const sel = compileItems(items, this.table, "t0", ctx);
    const dataSql = `WITH _w AS (${writeSql} RETURNING t0.*) SELECT coalesce(json_agg(_r), '[]'::json) AS data FROM (SELECT ${sel.list.join(", ")} FROM _w t0) _r`;
    return { dataSql, countSql: null, params: ctx.params.values };
  }

  // -- Exécution ------------------------------------------------------------

  private async execute(): Promise<DbResponse<Result>> {
    try {
      const { rows, count } = await this.run(async (q) => {
        const cache = await getSchemaCache(q);
        const { dataSql, countSql, params, countParams } = this.compile(cache);
        let count: number | null = null;
        let rows: unknown[] | null = null;
        if (countSql) {
          const res = await q.query(countSql, countParams ?? []);
          count = res.rows[0]?.count ?? 0;
        }
        if (dataSql) {
          const res = await q.query(dataSql, params);
          rows = this.action === "select" || this.returning ? (res.rows[0]?.data ?? []) : null;
        }
        return { rows, count };
      });

      const status = this.action === "insert" || this.action === "upsert" ? 201 : rows === null && this.action !== "select" ? 204 : 200;

      if (this.singleMode && rows) {
        if (rows.length === 1) {
          return { data: rows[0] as Result, error: null, count, status, statusText: "OK" };
        }
        if (rows.length === 0 && this.singleMode === "maybe") {
          return { data: null as Result, error: null, count, status, statusText: "OK" };
        }
        const error: DbError = {
          message: PGRST116,
          code: "PGRST116",
          details: `The result contains ${rows.length} rows`,
          hint: null,
        };
        if (this.shouldThrow) throw error;
        return { data: null, error, count: null, status: 406, statusText: "Not Acceptable" };
      }

      return { data: rows as Result, error: null, count, status, statusText: "OK" };
    } catch (err) {
      const error = toDbError(err);
      if (this.shouldThrow) throw error;
      if (process.env.NODE_ENV !== "production") {
        console.error(`[db] ${this.action} ${this.table}:`, error.message);
      }
      return { data: null, error, count: null, status: 400, statusText: "Bad Request" };
    }
  }

  then<R1 = DbResponse<Result>, R2 = never>(
    onfulfilled?: ((value: DbResponse<Result>) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): Promise<R1 | R2> {
    return this.execute().then(onfulfilled, onrejected);
  }
}

// ---------------------------------------------------------------------------
// rpc
// ---------------------------------------------------------------------------

export class RpcBuilder<T = any> implements PromiseLike<DbResponse<T>> {
  private singleMode: "single" | "maybe" | null = null;

  constructor(
    private readonly run: Runner,
    private readonly fn: string,
    private readonly args: Record<string, unknown>,
  ) {
    quoteIdent(fn);
  }

  single(): this {
    this.singleMode = "single";
    return this;
  }

  maybeSingle(): this {
    this.singleMode = "maybe";
    return this;
  }

  private async execute(): Promise<DbResponse<T>> {
    try {
      const data = await this.run(async (q) => {
        const cache = await getSchemaCache(q);
        const info = cache.functions.get(this.fn);
        if (!info) {
          throw relError(`Could not find the function public.${this.fn} in the schema cache`, "PGRST202");
        }
        const params = new Params();
        const argSql = Object.entries(this.args)
          .filter(([, v]) => v !== undefined)
          .map(([k, v]) => `${quoteIdent(k)} => ${params.push(serializeValue(v, undefined))}`)
          .join(", ");
        const call = `public.${quoteIdent(this.fn)}(${argSql})`;
        let sql: string;
        if (info.returnsVoid) sql = `SELECT ${call}, NULL::json AS data`;
        else if (info.returnsSet && info.returnsRow) sql = `SELECT coalesce(json_agg(_r), '[]'::json) AS data FROM ${call} _r`;
        else if (info.returnsSet) sql = `SELECT coalesce(json_agg(_r._v), '[]'::json) AS data FROM ${call} AS _r(_v)`;
        else if (info.returnsRow) sql = `SELECT row_to_json(_r) AS data FROM ${call} _r`;
        else sql = `SELECT to_json(${call}) AS data`;
        const res = await q.query(sql, params.values);
        return res.rows[0]?.data ?? null;
      });

      if (this.singleMode && Array.isArray(data)) {
        if (data.length === 1) return { data: data[0], error: null, count: null, status: 200, statusText: "OK" };
        if (data.length === 0 && this.singleMode === "maybe") {
          return { data: null as T, error: null, count: null, status: 200, statusText: "OK" };
        }
        return {
          data: null,
          error: { message: PGRST116, code: "PGRST116", details: `The result contains ${data.length} rows`, hint: null },
          count: null,
          status: 406,
          statusText: "Not Acceptable",
        };
      }
      return { data: data as T, error: null, count: null, status: 200, statusText: "OK" };
    } catch (err) {
      return { data: null, error: toDbError(err), count: null, status: 400, statusText: "Bad Request" };
    }
  }

  then<R1 = DbResponse<T>, R2 = never>(
    onfulfilled?: ((value: DbResponse<T>) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): Promise<R1 | R2> {
    return this.execute().then(onfulfilled, onrejected);
  }
}
