// =============================================================================
// Analyseur CSV (Lot 2, C5) — RFC 4180, sans dépendance.
//   - séparateur « , » ou « ; » (détecté sur la ligne d'en-tête, hors guillemets) ;
//   - UTF-8 avec ou sans BOM ; fins de ligne \n ou \r\n ;
//   - champs entre guillemets, guillemets doublés, retours à la ligne internes.
// Le contenu est une donnée : aucune cellule n'est jamais évaluée.
// =============================================================================

export const MAX_IMPORT_BYTES = 1_000_000;
export const MAX_IMPORT_ROWS = 500;

export interface ParsedCsv {
  delimiter: "," | ";";
  headers: string[];
  /** Lignes de données (hors en-tête et lignes vides), avec leur numéro dans le fichier. */
  rows: { line: number; cells: string[] }[];
}

export class CsvError extends Error {}

function detectDelimiter(text: string): "," | ";" {
  let inQuotes = false;
  let commas = 0;
  let semicolons = 0;
  for (const ch of text) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && (ch === "\n" || ch === "\r")) break;
    else if (!inQuotes && ch === ",") commas++;
    else if (!inQuotes && ch === ";") semicolons++;
  }
  return semicolons > commas ? ";" : ",";
}

export function parseCsv(input: string): ParsedCsv {
  if (input.length > MAX_IMPORT_BYTES) throw new CsvError("Fichier trop volumineux (1 Mo maximum).");
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  if (!text.trim()) throw new CsvError("Le fichier est vide.");
  const delimiter = detectDelimiter(text);

  const records: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let field = "";
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;
  let i = 0;
  const endField = () => {
    cells.push(field);
    field = "";
  };
  const endRecord = () => {
    endField();
    if (!(cells.length === 1 && cells[0].trim() === "")) records.push({ line: recordLine, cells });
    cells = [];
  };

  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      if (ch === "\n" || (ch === "\r" && text[i + 1] !== "\n")) line++;
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && field === "") {
      inQuotes = true;
      i++;
      continue;
    }
    if (ch === delimiter) {
      endField();
      i++;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      endRecord();
      if (ch === "\r" && text[i + 1] === "\n") i++;
      i++;
      line++;
      recordLine = line;
      continue;
    }
    field += ch;
    i++;
  }
  if (inQuotes) throw new CsvError("Guillemet non fermé dans le fichier.");
  if (field !== "" || cells.length > 0) endRecord();

  if (records.length === 0) throw new CsvError("Le fichier est vide.");
  const [head, ...data] = records;
  const headers = head.cells.map((h) => h.trim().toLowerCase());
  if (data.length === 0) throw new CsvError("Aucune ligne d'annonce sous l'en-tête.");
  if (data.length > MAX_IMPORT_ROWS) throw new CsvError(`Trop de lignes (${data.length}) : ${MAX_IMPORT_ROWS} au maximum par fichier.`);
  return { delimiter, headers, rows: data };
}

/**
 * Neutralise une cellule avant de l'écrire dans un CSV que l'utilisateur ouvrira
 * dans un tableur (injection de formule : =, +, -, @, tabulation, retour chariot).
 */
export function safeCsvCell(value: string): string {
  const v = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",;\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function toCsv(rows: string[][], delimiter: "," | ";" = ";"): string {
  return "﻿" + rows.map((r) => r.map(safeCsvCell).join(delimiter)).join("\r\n") + "\r\n";
}
