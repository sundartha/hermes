import assert from "node:assert/strict";
import { globSync } from "node:fs";
import { dirname, posix } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { echteKarte } from "../helpers/bausteinkarte.js";
import { regelMeldungen } from "../helpers/eslint-regel.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const EINGANG = "src/utils/eingang.ts";
const UHR_MELDUNG = /Uhr als Wert übergeben/;
const FACHLOGIK_BEREICHE = ["anrufe", "telefonie", "elevenlabs", "begriffe"];

const importMeldungen = regelMeldungen("no-restricted-imports");
const quelldateien = globSync("src/**/*.{js,ts}", { cwd: WURZEL }).sort();

function fachlogikDateien(bereich) {
  const { fachlogik } = echteKarte().bausteine.find(({ baustein }) => baustein === bereich);
  const muster = fachlogik.map((eintrag) => new RegExp(eintrag));
  return quelldateien.filter((datei) => muster.some((eintrag) => eintrag.test(datei)));
}

async function meldungen(datei, name, ziel = EINGANG) {
  const pfad = posix.relative(dirname(datei), ziel);
  const quelltext = `import { ${name} } from "${pfad.startsWith(".") ? pfad : `./${pfad}`}";\nexport const a = ${name};\n`;
  return (await importMeldungen(datei, quelltext)).map(({ message }) => message);
}

async function jeFachlogikDatei(bereich, name) {
  const dateien = fachlogikDateien(bereich);
  assert.ok(dateien.length > 0, `die Karte nennt keine vorhandene Fachlogik für ${bereich}, der Test prüft nichts`);
  return Promise.all(dateien.map(async (datei) => ({ datei, gefunden: await meldungen(datei, name) })));
}

for (const datei of ["src/anrufe/call-finish.ts", "src/anrufe/routen/voice.ts", "src/billing/stripe.ts"]) {
  test(`Kleinhelfer-Eingang: holt ${datei} sleep aus ${EINGANG}, meldet ESLint genau einmal, dass die Uhr als Wert kommt`, async () => {
    const gefunden = await meldungen(datei, "sleep");
    assert.equal(gefunden.length, 1, `${datei} darf nicht selbst warten, bekommen: ${JSON.stringify(gefunden)}`);
    assert.match(gefunden[0], UHR_MELDUNG);
  });
}

test("Kleinhelfer-Eingang: src/boot.js liegt außerhalb der Uhr-Regel und darf sleep aus dem Eingang holen", async () => {
  assert.deepEqual(await meldungen("src/boot.js", "sleep"), []);
});

for (const bereich of FACHLOGIK_BEREICHE) {
  test(`Kleinhelfer-Eingang: keine Fachlogik-Datei des Bausteins ${bereich} darf anfrage aus dem Eingang holen, sonst käme sie unbemerkt ins Netz`, async () => {
    for (const { datei, gefunden } of await jeFachlogikDatei(bereich, "anfrage")) {
      assert.equal(gefunden.length, 1, `${datei}: ${JSON.stringify(gefunden)}`);
      assert.match(gefunden[0], /anfrage/, datei);
      assert.doesNotMatch(gefunden[0], UHR_MELDUNG, datei);
    }
  });

  test(`Kleinhelfer-Eingang: keine Fachlogik-Datei des Bausteins ${bereich} darf sleep aus dem Eingang holen, sonst könnte sie unbemerkt warten`, async () => {
    for (const { datei, gefunden } of await jeFachlogikDatei(bereich, "sleep")) {
      assert.equal(gefunden.length, 1, `${datei}: ${JSON.stringify(gefunden)}`);
      assert.match(gefunden[0], UHR_MELDUNG, datei);
    }
  });

  test(`Kleinhelfer-Eingang: jede Fachlogik-Datei des Bausteins ${bereich} darf die reine Zeiteinheit MS_PER_SECOND aus dem Eingang holen`, async () => {
    for (const { datei, gefunden } of await jeFachlogikDatei(bereich, "MS_PER_SECOND")) assert.deepEqual(gefunden, [], datei);
  });

  test(`Kleinhelfer-Eingang: die Uhr-Regel für direkte Wege gilt in der Fachlogik des Bausteins ${bereich} weiter`, async () => {
    const [datei] = fachlogikDateien(bereich);
    const direkt = await meldungen(datei, "sleep", "src/utils/uhr-warten.ts");
    const ausNode = await importMeldungen(datei, 'import { setTimeout as warte } from "node:timers/promises";\nexport const a = warte;\n');
    for (const gefunden of [direkt, ausNode.map(({ message }) => message)]) {
      assert.equal(gefunden.length, 1, `${datei}: ${JSON.stringify(gefunden)}`);
      assert.match(gefunden[0], UHR_MELDUNG);
    }
  });
}

test("Kleinhelfer-Eingang: src/anrufe/alert-sms.ts steht nicht in der Fachlogik-Liste und darf anfrage aus dem Eingang holen", async () => {
  const datei = "src/anrufe/alert-sms.ts";
  assert.ok(!fachlogikDateien("anrufe").includes(datei), `${datei} ist inzwischen Fachlogik, der Test braucht eine andere Datei`);
  assert.deepEqual(await meldungen(datei, "anfrage"), []);
});
