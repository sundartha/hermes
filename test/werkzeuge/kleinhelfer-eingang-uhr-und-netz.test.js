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
  test(`Kleinhelfer-Eingang: jede Fachlogik-Datei des Bausteins ${bereich} darf aus dem Eingang weder anfrage noch sleep holen, MS_PER_SECOND schon`, async () => {
    const dateien = fachlogikDateien(bereich);
    assert.ok(dateien.length > 0, `die Karte nennt keine vorhandene Fachlogik für ${bereich}, der Test prüft nichts`);
    const ohneNetzMeldung = [];
    const ohneUhrMeldung = [];
    const zuUnrecht = [];
    for (const datei of dateien) {
      const netz = await meldungen(datei, "anfrage");
      if (netz.length !== 1 || !netz[0].includes("anfrage") || UHR_MELDUNG.test(netz[0])) ohneNetzMeldung.push(datei);
      const uhr = await meldungen(datei, "sleep");
      if (uhr.length !== 1 || !UHR_MELDUNG.test(uhr[0])) ohneUhrMeldung.push(datei);
      if ((await meldungen(datei, "MS_PER_SECOND")).length > 0) zuUnrecht.push(datei);
    }
    assert.deepEqual(zuUnrecht, [], "reine Zeiteinheiten sind in der Fachlogik erlaubt");
    assert.deepEqual(ohneNetzMeldung, [], "diese Fachlogik könnte unbemerkt ins Netz: erwartet wird genau eine Meldung zu anfrage, die nicht von der Uhr spricht");
    assert.deepEqual(ohneUhrMeldung, [], "diese Fachlogik könnte unbemerkt warten: erwartet wird genau eine Uhr-Meldung");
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
