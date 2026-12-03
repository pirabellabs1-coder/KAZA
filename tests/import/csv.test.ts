// Lot 2, C5 — analyseur CSV et validation des lignes (fonctions pures).
// Lancement : npx tsx --test tests/import/csv.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { CsvError, MAX_IMPORT_ROWS, parseCsv, safeCsvCell, toCsv } from "../../src/lib/import/csv";
import { mapRow, missingColumns } from "../../src/lib/import/listing-rows";

const HEAD = "reference_externe;titre;description;offre;type;prix;pays;ville;quartier;adresse;chambres;salles_de_bain;surface_m2;equipements;latitude;longitude";
const ROW = "APT-1;Appartement test lumineux;Description suffisamment longue pour passer la validation du formulaire.;location;appartement;150 000;BJ;cotonou;Cadjèhoun;Rue 12.345, Cadjèhoun;2;1;85;Climatisation|Parking;;";

describe("parseCsv", () => {
  it("séparateur « ; », BOM, fins de ligne CRLF, lignes vides ignorées", () => {
    const p = parseCsv(`﻿${HEAD}\r\n${ROW}\r\n\r\n`);
    assert.equal(p.delimiter, ";");
    assert.equal(p.headers[0], "reference_externe");
    assert.equal(p.rows.length, 1);
    assert.equal(p.rows[0].line, 2);
  });

  it("séparateur « , » avec champs entre guillemets, virgules et retours à la ligne internes", () => {
    const p = parseCsv(`a,b,c\n"x, y","multi\nligne","il dit ""bonjour"""\n`);
    assert.equal(p.delimiter, ",");
    assert.deepEqual(p.rows[0].cells, ["x, y", "multi\nligne", 'il dit "bonjour"']);
  });

  it("erreurs : vide, sans données, guillemet non fermé, trop de lignes", () => {
    assert.throws(() => parseCsv(""), CsvError);
    assert.throws(() => parseCsv("a;b\n"), CsvError);
    assert.throws(() => parseCsv('a;b\n"x;y\n'), CsvError);
    assert.throws(() => parseCsv(`a\n${"1\n".repeat(MAX_IMPORT_ROWS + 1)}`), /Trop de lignes/);
  });

  it("numéros de ligne exacts avec un retour chariot seul dans un champ", () => {
    const p = parseCsv(`a;b\n"x\ry";1\nz;2\n`);
    assert.deepEqual(
      p.rows.map((r) => r.line),
      [2, 4],
    );
  });

  it("le modèle fourni se lit sans erreur", () => {
    const text = readFileSync("public/modeles/kaabo-import-annonces.csv", "utf8");
    const p = parseCsv(text);
    assert.deepEqual(missingColumns(p.headers), []);
    for (const r of p.rows) assert.deepEqual(mapRow(p.headers, r.cells, r.line).errors, [], `ligne ${r.line}`);
  });
});

describe("mapRow", () => {
  const headers = HEAD.split(";");
  const row = (patch: Record<string, string> = {}) => {
    const cells = ROW.split(";");
    for (const [k, v] of Object.entries(patch)) cells[headers.indexOf(k)] = v;
    return mapRow(headers, cells, 2);
  };

  it("ligne valide : données du formulaire, ville à l'orthographe de référence, prix avec espaces", () => {
    const r = row();
    assert.deepEqual(r.errors, []);
    assert.equal(r.data?.city, "Cotonou");
    assert.equal(r.data?.price, 150000);
    assert.equal(r.data?.propertyType, "APARTMENT");
    assert.equal(r.data?.listingType, "RENT");
    assert.deepEqual(r.data?.amenities, ["Climatisation", "Parking"]);
    assert.equal(r.data?.exactLocationPublic, false);
  });

  it("aucune colonne ne peut définir statut, validation ou propriétaire", () => {
    const h = [...headers, "status", "approved_at", "owner_id"];
    const r = mapRow(h, [...ROW.split(";"), "AVAILABLE", "2026-01-01", "00000000-0000-0000-0000-000000000000"], 2);
    assert.deepEqual(r.errors, []);
    assert.equal("status" in (r.data ?? {}), false);
    assert.equal("approved_at" in (r.data ?? {}), false);
    assert.equal("owner_id" in (r.data ?? {}), false);
  });

  it("erreurs compréhensibles, avec le nom de la colonne", () => {
    assert.match(row({ reference_externe: "" }).errors.join(), /reference_externe manquante/);
    assert.match(row({ offre: "louage" }).errors.join(), /offre/);
    assert.match(row({ type: "château" }).errors.join(), /type inconnu/);
    assert.match(row({ prix: "abc" }).errors.join(), /prix : nombre attendu/);
    assert.match(row({ pays: "ZZ" }).errors.join(), /pays inconnu/);
    assert.match(row({ latitude: "6.3" }).errors.join(), /latitude et longitude/);
    assert.match(row({ titre: "Abc" }).errors.join(), /^titre :/);
    assert.match(row({ chambres: "50" }).errors.join(), /chambres :/);
  });

  it("prix : séparateurs de milliers acceptés, jamais « 150.000 » lu comme 150", () => {
    for (const p of ["150000", "150 000", "150.000", "150,000", "1.500.000"]) {
      const r = row({ prix: p });
      assert.deepEqual(r.errors, [], p);
      assert.equal(r.data?.price, Number(p.replace(/[ .,]/g, "")), p);
    }
    for (const p of ["150.5", "150,50", "1.50.000", "15.0000", "-150000"]) {
      assert.match(row({ prix: p }).errors.join(), /prix : nombre attendu/, p);
    }
    assert.match(row({ chambres: "2.5" }).errors.join(), /chambres : nombre attendu/);
  });

  it("colonnes obligatoires absentes détectées", () => {
    assert.deepEqual(missingColumns(["titre", "prix"]).includes("reference_externe"), true);
  });
});

describe("rapport CSV", () => {
  it("formules neutralisées (=, +, -, @) et cellules échappées", () => {
    assert.equal(safeCsvCell("=HYPERLINK(\"x\")"), `"'=HYPERLINK(""x"")"`);
    assert.equal(safeCsvCell("+33"), "'+33");
    assert.equal(safeCsvCell("@SUM(A1)"), "'@SUM(A1)");
    assert.equal(safeCsvCell("texte; avec séparateur"), '"texte; avec séparateur"');
    assert.ok(toCsv([["a", "-1"]]).includes("'-1"));
  });
});
