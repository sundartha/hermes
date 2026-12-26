import assert from "node:assert/strict";
import { globSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { kindUmgebung } from "./kind-umgebung.mjs";
import { skriptLauf } from "./skript-lauf.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const TEXTDATEIEN = globSync("src/i18n/**/*.{js,ts}", { cwd: WURZEL }).map((datei) => new URL(`../../${datei}`, import.meta.url).href);
const WEBSITE_DATEI = "apps/web/package.json";
const ZEITGRENZE = { timeout: 120_000 };

const BEOBACHTE_LADEN = `
  import fs from "node:fs";
  import { registerHooks, syncBuiltinESMExports } from "node:module";
  import { relative, resolve } from "node:path";
  import { fileURLToPath } from "node:url";

  const gelesen = new Set();
  const merke = (ziel) => {
    if (typeof ziel !== "string" && !(ziel instanceof URL)) return;
    const pfad = String(ziel).startsWith("file:") ? fileURLToPath(ziel) : resolve(String(ziel));
    const ort = relative(process.cwd(), pfad);
    if (ort.startsWith("apps/web/")) gelesen.add(ort);
  };
  const beobachte = (modul, namen) => {
    for (const name of namen) {
      const echt = modul[name];
      modul[name] = (ziel, ...rest) => (merke(ziel), echt.call(modul, ziel, ...rest));
    }
  };
  beobachte(fs, ["readFileSync", "openSync", "readFile", "open", "createReadStream"]);
  beobachte(fs.promises, ["readFile", "open"]);
  syncBuiltinESMExports();
  registerHooks({ load: (url, kontext, weiter) => (merke(url), weiter(url, kontext)) });

  for (const modul of process.argv.slice(1)) await import(modul);
  console.log(JSON.stringify([...gelesen].sort()));
`;

async function gelesenAusDerWebsite(module) {
  const lauf = await skriptLauf(
    "Laden mit beobachteten Lesezugriffen",
    [process.execPath, "--input-type=module", "--eval", BEOBACHTE_LADEN, ...module],
    { cwd: WURZEL, env: kindUmgebung() },
  );
  assert.equal(lauf.status, 0, `das Laden brach ab:\n${lauf.ausgabe}`);
  return JSON.parse(lauf.stdout);
}

test("Texte: keine Datei aus src/i18n/ liest beim Laden aus der Website, sonst bricht eine geänderte AGB-Datei auch Migrationen und Betriebsskripte", ZEITGRENZE, async () => {
  assert.ok(TEXTDATEIEN.length > 0, "in src/i18n/ liegt keine Datei, der Test prüft nichts");
  assert.deepEqual(await gelesenAusDerWebsite(TEXTDATEIEN), [], "diese Dateien der Website werden beim Laden der Texte gelesen");
});

test("Texte: die Beobachtung bemerkt es, wenn ein Modul beim Laden aus der Website liest", ZEITGRENZE, async () => {
  const liest = `data:text/javascript,${encodeURIComponent(`import { readFileSync } from "node:fs"; readFileSync("${WEBSITE_DATEI}");`)}`;
  assert.deepEqual(await gelesenAusDerWebsite([liest]), [WEBSITE_DATEI]);
});
