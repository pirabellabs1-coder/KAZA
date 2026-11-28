/**
 * Détecte les écarts entre le code et le schéma créé par les migrations :
 * tables / colonnes référencées dans `.from("t").select(...)`, filtres
 * (`.eq("col", …)`, `.order("col")`…) et clés d'objets passés à insert /
 * update / upsert, absentes de la base.
 *
 *   TEST_DATABASE_URL=... npx tsx tests/db/schema-drift.ts
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { Pool } from "pg";

import { parseSelect, type SelectItem } from "../../src/lib/db/postgrest-parse";

const url = process.env.TEST_DATABASE_URL ?? "postgres://postgres:kazalocal@localhost:54329/kaza";

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

async function main() {
  const pool = new Pool({ connectionString: url });
  const cols = await pool.query<{ table: string; column: string }>(`
    SELECT c.relname AS table, a.attname AS column
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND a.attnum > 0 AND NOT a.attisdropped AND c.relkind IN ('r','v','m','p')`);
  const schema = new Map<string, Set<string>>();
  for (const r of cols.rows) {
    if (!schema.has(r.table)) schema.set(r.table, new Set());
    schema.get(r.table)!.add(r.column);
  }
  const fns = new Set(
    (await pool.query<{ name: string }>(`SELECT p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'`)).rows.map((r) => r.name),
  );
  await pool.end();

  const missingTables = new Map<string, Set<string>>();
  const missingCols = new Map<string, Set<string>>(); // "table.col" → fichiers
  const missingFns = new Map<string, Set<string>>();
  const note = (m: Map<string, Set<string>>, k: string, f: string) => {
    if (!m.has(k)) m.set(k, new Set());
    m.get(k)!.add(f.replace(/\\/g, "/").replace(/^.*?src\//, "src/"));
  };

  const checkItems = (items: SelectItem[], table: string, file: string) => {
    const tcols = schema.get(table);
    if (!tcols) return;
    for (const it of items) {
      if (it.kind === "column" && !tcols.has(it.name)) note(missingCols, `${table}.${it.name}`, file);
      if (it.kind === "embed") {
        if (!schema.has(it.relation)) note(missingTables, it.relation, file);
        else checkItems(it.children, it.relation, file);
      }
    }
  };

  for (const file of walk("src")) {
    const src = readFileSync(file, "utf8");

    for (const m of src.matchAll(/\.rpc\(\s*["'](\w+)["']/g)) {
      if (!fns.has(m[1])) note(missingFns, m[1], file);
    }

    // Chaque chaîne .from("t") … jusqu'au prochain ";" ou ".from(".
    const re = /\.from\(\s*["'](\w+)["']\s*\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
      const table = m[1];
      const rest = src.slice(m.index + m[0].length);
      const stop = rest.search(/;\s*\n|\.from\(/);
      const chain = stop === -1 ? rest.slice(0, 3000) : rest.slice(0, stop);
      // Les buckets de stockage ne sont pas des tables.
      if (/^\s*\.(upload|getPublicUrl|createSignedUrl|remove|download)\(/.test(chain)) continue;
      if (!schema.has(table)) {
        note(missingTables, table, file);
        continue;
      }
      const sel = /^\s*\.select\(\s*([`"'])([\s\S]*?)\1/.exec(chain) ?? /\)\s*\.select\(\s*([`"'])([\s\S]*?)\1/.exec(chain);
      if (sel && !sel[2].includes("${")) {
        try {
          checkItems(parseSelect(sel[2]), table, file);
        } catch {
          /* sélection dynamique */
        }
      }
      for (const f of chain.matchAll(/\.(eq|neq|gt|gte|lt|lte|is|in|ilike|like|order|contains)\(\s*["']([\w]+)["']/g)) {
        if (!schema.get(table)!.has(f[2])) note(missingCols, `${table}.${f[2]}`, file);
      }
      // Clés d'objet littéral directement passé à insert/update/upsert.
      const w = /\.(insert|update|upsert)\(\s*(\[\s*)?\{([\s\S]*?)\}\s*(\]\s*)?[,)]/.exec(chain);
      if (w) {
        for (const k of w[3].matchAll(/(?:^|[,{\n])\s*([a-z_][a-z0-9_]*)\s*:/g)) {
          if (!schema.get(table)!.has(k[1])) note(missingCols, `${table}.${k[1]}`, file);
        }
        for (const k of w[3].matchAll(/(?:^|[,{\n])\s*([a-z_][a-z0-9_]*)\s*(?=,|\n|$)/g)) {
          if (k[1].length > 1 && !schema.get(table)!.has(k[1])) note(missingCols, `${table}.${k[1]} (raccourci)`, file);
        }
      }
    }
  }

  const dump = (title: string, m: Map<string, Set<string>>) => {
    console.log(`\n### ${title} (${m.size})`);
    for (const [k, files] of [...m.entries()].sort()) console.log(`${k}  ←  ${[...files].slice(0, 3).join(", ")}${files.size > 3 ? ` (+${files.size - 3})` : ""}`);
  };
  dump("Tables absentes", missingTables);
  dump("Colonnes absentes", missingCols);
  dump("Fonctions rpc absentes", missingFns);
}

void main();
