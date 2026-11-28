/**
 * Valeur « contient » sûre pour une chaîne `.or()` PostgREST construite avec
 * une saisie utilisateur :
 *   q.or(`title.ilike.${containsPattern(term)},address.ilike.${containsPattern(term)}`)
 *
 * - retire les caractères qui structurent le filtre ou la chaîne entre
 *   guillemets (`"` `\` `*`) : impossible d'ajouter des clauses ;
 * - échappe les jokers LIKE (`%`, `_`) : recherche littérale ;
 * - entoure la valeur de guillemets doubles (virgules et parenthèses deviennent
 *   du texte, pas de nouveaux filtres).
 */
export function containsPattern(term: string): string {
  const cleaned = (term ?? "")
    .replace(/["\\*]/g, "")
    .replace(/[%_]/g, (c) => `\\${c}`)
    .trim()
    .slice(0, 200);
  return `"%${cleaned}%"`;
}
