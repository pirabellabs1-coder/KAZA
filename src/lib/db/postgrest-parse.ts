/**
 * Analyseurs de la syntaxe PostgREST utilisée par supabase-js :
 *   - liste de sélection : "id, title, owner:users!owner_id(first_name), photos:property_photos(*)"
 *   - filtres logiques  : "title.ilike.*abc*,and(status.eq.DRAFT,created_at.gte.2026-01-01)"
 *
 * Module pur (aucune dépendance serveur) : testable isolément.
 */

// ---------------------------------------------------------------------------
// Sélection
// ---------------------------------------------------------------------------

export type SelectItem =
  | { kind: "star" }
  | { kind: "column"; name: string; alias: string; cast?: string }
  | {
      kind: "embed";
      alias: string;
      relation: string;
      hint?: string;
      inner: boolean;
      children: SelectItem[];
    };

/** Découpe sur les virgules de profondeur 0 (hors parenthèses et guillemets). */
export function splitTopLevel(input: string, sep = ","): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inQuotes = false;
  let current = "";
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === '"' && input[i - 1] !== "\\") inQuotes = !inQuotes;
    if (!inQuotes) {
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      else if (ch === sep && depth === 0) {
        parts.push(current);
        current = "";
        continue;
      }
    }
    current += ch;
  }
  if (current.trim() !== "") parts.push(current);
  return parts.map((p) => p.trim()).filter((p) => p !== "");
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

function assertIdent(name: string, context: string): string {
  if (!IDENT.test(name)) {
    throw new Error(`Identifiant invalide dans ${context} : "${name}"`);
  }
  return name;
}

export function parseSelect(input: string | undefined | null): SelectItem[] {
  const src = (input ?? "*").trim() || "*";
  return splitTopLevel(src).map(parseSelectItem);
}

function parseSelectItem(raw: string): SelectItem {
  const item = raw.replace(/\s+/g, " ").trim();
  if (item === "*") return { kind: "star" };

  const parenIdx = item.indexOf("(");
  if (parenIdx !== -1) {
    if (!item.endsWith(")")) {
      throw new Error(`Sélection mal formée : "${raw}"`);
    }
    const head = item.slice(0, parenIdx).trim();
    const body = item.slice(parenIdx + 1, -1);

    let alias: string | undefined;
    let rest = head;
    const colon = head.indexOf(":");
    if (colon !== -1) {
      alias = head.slice(0, colon).trim();
      rest = head.slice(colon + 1).trim();
    }
    const [relation, ...mods] = rest.split("!").map((s) => s.trim());
    let inner = false;
    let hint: string | undefined;
    for (const m of mods) {
      if (m === "inner") inner = true;
      else if (m === "left") inner = false;
      else hint = assertIdent(m, "indice de relation");
    }
    assertIdent(relation, "relation");
    return {
      kind: "embed",
      alias: assertIdent(alias ?? relation, "alias"),
      relation,
      hint,
      inner,
      children: parseSelect(body),
    };
  }

  let alias: string | undefined;
  let rest = item;
  // "alias:col" (mais pas "col::type")
  const colonMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s*:(?!:)\s*(.+)$/.exec(item);
  if (colonMatch) {
    alias = colonMatch[1];
    rest = colonMatch[2];
  }
  let cast: string | undefined;
  const castIdx = rest.indexOf("::");
  if (castIdx !== -1) {
    cast = rest.slice(castIdx + 2).trim();
    rest = rest.slice(0, castIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_ ]*(\[\])?$/.test(cast)) {
      throw new Error(`Cast invalide : "${cast}"`);
    }
  }
  const name = assertIdent(rest.trim(), "colonne");
  return { kind: "column", name, alias: alias ?? name, cast };
}

// ---------------------------------------------------------------------------
// Filtres
// ---------------------------------------------------------------------------

export type FilterOp =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "like"
  | "ilike"
  | "is"
  | "in"
  | "cs" // contains
  | "cd"; // containedBy

export type Filter =
  | {
      type: "cond";
      /** chemin : "status" ou "rental.property.owner_id" */
      column: string;
      op: FilterOp;
      value: unknown;
      negate: boolean;
    }
  | { type: "group"; mode: "and" | "or"; items: Filter[]; negate: boolean };

const OPS: ReadonlySet<string> = new Set([
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "like",
  "ilike",
  "is",
  "in",
  "cs",
  "cd",
]);

/** Alias supabase-js → opérateur PostgREST. */
export function normalizeOp(op: string): FilterOp {
  const map: Record<string, FilterOp> = {
    contains: "cs",
    containedBy: "cd",
  };
  const o = map[op] ?? op;
  if (!OPS.has(o)) throw new Error(`Opérateur de filtre non supporté : "${op}"`);
  return o as FilterOp;
}

function unquote(v: string): string {
  const t = v.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).replace(/\\"/g, '"');
  }
  return t;
}

/** Convertit une valeur texte PostgREST dans la forme attendue par l'opérateur. */
export function parseFilterValue(op: FilterOp, raw: string): unknown {
  if (op === "is") {
    const v = raw.trim().toLowerCase();
    if (v === "null") return null;
    if (v === "true") return true;
    if (v === "false") return false;
    if (v === "unknown") return null;
    throw new Error(`Valeur invalide pour "is" : "${raw}"`);
  }
  if (op === "in") {
    const t = raw.trim();
    const inner = t.startsWith("(") && t.endsWith(")") ? t.slice(1, -1) : t;
    if (inner.trim() === "") return [];
    return splitTopLevel(inner).map(unquote);
  }
  if (op === "cs" || op === "cd") {
    const t = raw.trim();
    if (t.startsWith("{") && t.endsWith("}")) {
      const inner = t.slice(1, -1);
      return inner.trim() === "" ? [] : splitTopLevel(inner).map(unquote);
    }
    // valeur JSON (jsonb @>)
    try {
      return JSON.parse(t);
    } catch {
      return t;
    }
  }
  if (op === "like" || op === "ilike") {
    return unquote(raw).replace(/\*/g, "%");
  }
  return unquote(raw);
}

/** Analyse un élément "col.op.valeur", "col.not.op.valeur", "and(...)", "not.or(...)". */
function parseLogicItem(raw: string): Filter {
  let item = raw.trim();
  let negate = false;
  if (item.startsWith("not.") && /^not\.(and|or)\(/.test(item)) {
    negate = true;
    item = item.slice(4);
  }
  const groupMatch = /^(and|or)\(([\s\S]*)\)$/.exec(item);
  if (groupMatch) {
    return {
      type: "group",
      mode: groupMatch[1] as "and" | "or",
      items: splitTopLevel(groupMatch[2]).map(parseLogicItem),
      negate,
    };
  }

  const firstDot = item.indexOf(".");
  if (firstDot === -1) throw new Error(`Filtre mal formé : "${raw}"`);
  const column = item.slice(0, firstDot);
  let rest = item.slice(firstDot + 1);
  if (rest.startsWith("not.")) {
    negate = !negate;
    rest = rest.slice(4);
  }
  const opDot = rest.indexOf(".");
  if (opDot === -1) throw new Error(`Filtre mal formé : "${raw}"`);
  const op = normalizeOp(rest.slice(0, opDot));
  const value = parseFilterValue(op, rest.slice(opDot + 1));
  return { type: "cond", column: column.trim(), op, value, negate };
}

/** `.or("a.eq.1,and(b.eq.2,c.gte.3)")` → groupe OR. */
export function parseLogicTree(input: string, mode: "and" | "or"): Filter {
  return {
    type: "group",
    mode,
    items: splitTopLevel(input).map(parseLogicItem),
    negate: false,
  };
}
