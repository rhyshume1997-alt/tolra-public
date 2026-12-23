/**
 * BOUNDARY (shared, lib/customer-name.ts): the one TypeScript copy of the database's import_norm_name. Pins every rule of the SQL, and the SQL itself, so
 * a change to either is seen here. No network, made-up names only.
 */
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { normaliseName as scriptCopy } from "../../scripts/sliq-import/ids.mjs";
import { importNormName, sameCustomerName } from "@/lib/customer-name";
import { normaliseName as validatorCopy } from "@/lib/sliq-validate/validate";

const CASES: Array<[string, unknown, string]> = [
  ["null is nothing", null, ""],
  ["accents come off", "Éclair Métaux", "eclair metaux"],
  ["an accent typed as its own character too", "E\u0301clair", "eclair"],
  ["compatibility letters are plain ones (NFKD)", "Ｆｕｌｌ ﬁt", "full fit"],
  ["capitals are small letters", "ACME", "acme"],
  ["& is and", "Pike & Co", "pike and co"],
  ["& with no spaces is and", "Pike&Co", "pike and co"],
  ["punctuation is a space, never nothing", "A.B.C. (UK)", "a b c uk"],
  ["an apostrophe is a space", "O'Tool", "o tool"],
  ["a letter outside a to z is a space", "Ørsted", "rsted"],
  ["an underscore is a space", "Acme_Limited", "acme ltd"],
  ["Limited is ltd", "Acme Limited", "acme ltd"],
  ["every Limited", "Limited Tools Limited", "ltd tools ltd"],
  ["only the word itself", "Unlimited Limitedly", "unlimited limitedly"],
  ["Limited straight after punctuation", "Acme-Limited.", "acme ltd"],
  ["double spaces are one", "Acme   Ltd", "acme ltd"],
  ["tabs, line ends and hard spaces are spaces", "Acme\t\n\u00a0Ltd", "acme ltd"],
  ["outer spaces go", "  Acme Ltd. ", "acme ltd"],
  ["a name with none of these letters is nothing", "株式会社", ""],
];

describe("importNormName", () => {
  it.each(CASES)("%s", (_rule, name, expected) => {
    expect(importNormName(name)).toBe(expected);
    // The import script's copy is the one tests/db/data-import.test.ts compares with the database.
    expect(scriptCopy(name)).toBe(expected);
  });

  it("is what the import file check uses too", () => { expect(validatorCopy).toBe(importNormName); });

  it("the SQL still has these rules and one definition", () => {
    const folder = "supabase/migrations";
    const defining = readdirSync(folder).filter((file) => /FUNCTION public\.import_norm_name\(p_name/i.test(readFileSync(`${folder}/${file}`, "utf8")));
    expect(defining).toEqual(["076_data_import.sql"]);
    const sql = readFileSync(`${folder}/076_data_import.sql`, "utf8");
    const body = /FUNCTION public\.import_norm_name\(p_name TEXT\)[\s\S]*?AS \$\$([\s\S]*?)\$\$/.exec(sql)![1].replace(/\s+/g, "");
    expect(body).toBe(String.raw`SELECT btrim( regexp_replace( regexp_replace( regexp_replace(
      replace(lower(regexp_replace(normalize(coalesce(p_name, ''), NFKD), '[${"\u0300-\u036f"}]', '', 'g') COLLATE "C"), '&', ' and '),
      '[^a-z0-9 ]+', ' ', 'g'), '\mlimited\M', 'ltd', 'g'), ' +', ' ', 'g'), ' ')`.replace(/\s+/g, ""));
  });
});

describe("sameCustomerName", () => {
  it.each([
    ["Acme Limited", "ACME Ltd.", true], ["Pike & Co", "Pike and Co", true], ["Éclair  Ltd", "Eclair Ltd", true], [null, "", true],
    ["Acme Ltd", "Acme", false], ["Acme Ltd", "Acme UK Ltd", false], ["O'Tool", "OTool", false], ["", "Acme", false],
    // Nothing of either is left by the rule, so only the same spelling is the same customer.
    ["株式会社", "有限会社", false], ["株式会社", " 株式会社 ", true],
  ])("%s and %s: %s", (a, b, same) => { expect(sameCustomerName(a, b)).toBe(same); expect(sameCustomerName(b, a)).toBe(same); });
});
