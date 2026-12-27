import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { bausteinPruefung, fachlogikVon, karteAus, testZugaenge, zuordnung } from "../../tools/bausteine.mjs";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { KARTE, echteKarte } from "../helpers/bausteinkarte.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const NUTZER = "src/anrufe/eingang.ts";
const ZEITGRENZE = { timeout: 120_000 };
const GRUNDLAGEN = [
  { baustein: "basis", eingang: "src/utils/eingang.ts", innen: ["src/utils/util.ts", "src/utils/http.ts"] },
  { baustein: "begriffe", eingang: "src/begriffe/eingang.ts", innen: ["src/begriffe/anrufe.ts"] },
  { baustein: "texte", eingang: "src/i18n/eingang.ts", innen: ["src/i18n/locales.ts"] },
  {
    baustein: "konfiguration",
    eingang: "src/config.ts",
    innen: ["src/konfiguration/boot-guard.ts", "src/konfiguration/betterstack-alarm.ts", "src/konfiguration/minuten-je-tarif.ts"],
  },
  { baustein: "sperrdaten", eingang: "src/sperrdaten/eingang.ts", innen: ["src/sperrdaten/restricted-data.ts", "src/sperrdaten/log-maske.ts"] },
];

const LOSE_DATEI = /^src\/[^/]+\.[^/]+$/;
const ERLAUBT_IN_DER_WURZEL = [
  "src/abschalten.js",
  "src/abschaltweiche.js",
  "src/app.js",
  "src/boot.js",
  "src/config.ts",
  "src/mcp-server.js",
  "src/process-guards.js",
  "src/server.js",
  "src/store.js",
  "src/zeitsteuerung.js",
];

const roh = echteKarte();
const karte = karteAus(roh);
const bausteinVon = (pfad) => zuordnung(karte, pfad).baustein?.baustein;

function importBefunde(von, nach) {
  const { eingaenge, richtung } = bausteinPruefung(karte, { dateien: [von, nach], importe: [{ von, nach }] });
  return [...eingaenge, ...richtung];
}

async function leseImporte(...ordner) {
  const lauf = await skriptLauf(
    "depcruise",
    [join(WURZEL, "node_modules/.bin/depcruise"), ...ordner, "--config", ".dependency-cruiser.cjs", "--output-type", "json"],
    { cwd: WURZEL },
  );
  assert.equal(lauf.status, 0, `depcruise lief nicht durch:\n${lauf.stderr}`);
  const { modules } = JSON.parse(lauf.stdout);
  return modules.flatMap(({ source, dependencies }) => dependencies.map(({ resolved }) => ({ von: source, nach: resolved })));
}

let gelesen;
function importeInSrc() {
  gelesen ??= leseImporte("src");
  return gelesen;
}

for (const { baustein, eingang, innen } of GRUNDLAGEN) {
  test(`Grundlagen-Eingang: der Baustein ${baustein} hat in der echten Karte genau den einen Eingang ${eingang}`, () => {
    const eintrag = roh.bausteine.find(({ baustein: name }) => name === baustein);
    assert.ok(eintrag, `${KARTE} führt keinen Baustein ${baustein}`);
    assert.deepEqual(eintrag.eingaenge, [eingang]);
  });

  for (const datei of innen) {
    test(`Grundlagen-Eingang: importiert ein anderer Bereich ${datei} direkt, meldet die Prüfung genau einen Befund, über ${eingang} keinen`, () => {
      assert.ok(existsSync(join(WURZEL, datei)), `${datei} gibt es nicht, der Test prüft nichts`);
      assert.equal(bausteinVon(datei), baustein, `${datei} gehört nicht zu ${baustein}, die Prüfung sähe den Import gar nicht`);
      assert.equal(bausteinVon(eingang), baustein, `${eingang} gehört nicht zu ${baustein}`);
      const zeilen = importBefunde(NUTZER, datei);
      assert.equal(zeilen.length, 1, `erwartet genau einen Befund, bekommen: ${JSON.stringify(zeilen)}`);
      assert.ok(zeilen[0].includes(`ist kein Eingang von ${baustein}`), zeilen[0]);
      assert.deepEqual(importBefunde(NUTZER, eingang), []);
    });
  }
}

test("Grundlagen-Eingang: alle Kleinhelfer liegen in src/utils/, keiner lose in der Wurzel von src/", () => {
  assert.deepEqual(roh.bausteine.find(({ baustein }) => baustein === "basis").quellen, ["src/utils/"]);
});

test("Wurzel von src/: dort liegen nur Einstieg, Konfiguration und die Speicher-Fassade, jede andere Datei gehört in den Ordner ihres Bereichs", () => {
  const quellen = roh.bausteine.flatMap((eintrag) => eintrag.quellen);
  const lose = quellen.filter((quelle) => LOSE_DATEI.test(quelle)).sort();
  assert.deepEqual(lose, ERLAUBT_IN_DER_WURZEL, `jede Datei in src/ steht in ${KARTE} bei ihrem Baustein, diese Liste zeigt also alle losen Dateien`);
});

for (const { baustein, eingang } of GRUNDLAGEN) {
  test(`Grundlagen-Eingang: keine Datei in src/ aus einem anderen Baustein, auch nicht der Start, importiert ${baustein} an ${eingang} vorbei, auch nicht als Typ`, ZEITGRENZE, async () => {
    const vonAussen = (await importeInSrc()).filter(({ von, nach }) => bausteinVon(nach) === baustein && bausteinVon(von) !== baustein);
    assert.ok(vonAussen.length > 0, `niemand importiert ${baustein}, der Test prüft nichts`);
    const vorbei = vonAussen.filter(({ nach }) => nach !== eingang).map(({ von, nach }) => `${von} → ${nach}`);
    assert.deepEqual(vorbei, [], `diese Importe müssen über ${eingang} laufen`);
  });
}

const TEST_ZUGAENGE = [...testZugaenge(roh), ...GRUNDLAGEN.flatMap(({ baustein }) => fachlogikVon(roh, baustein))].map((muster) => new RegExp(muster));
const istTestZugang = (pfad) => TEST_ZUGAENGE.some((muster) => muster.test(pfad));

for (const { baustein, eingang } of GRUNDLAGEN) {
  test(`Grundlagen-Eingang: Tests dürfen ${baustein} über ${eingang} importieren`, () => {
    assert.ok(istTestZugang(eingang), `${eingang} fehlt unter testEingaenge in ${KARTE}`);
  });
}

for (const datei of ["src/utils/util.ts", "src/utils/log-geheimnisse.ts", "src/i18n/mcp-texts.ts", "src/sperrdaten/log-maske.ts"]) {
  test(`Grundlagen-Eingang: Tests dürfen das Innenteil ${datei} nicht direkt importieren`, () => {
    assert.ok(existsSync(join(WURZEL, datei)), `${datei} gibt es nicht, der Test prüft nichts`);
    assert.ok(!istTestZugang(datei), `${datei} steht in ${KARTE} als Test-Zugang, obwohl der Eingang des Bausteins dafür da ist`);
  });
}

test("Grundlagen-Eingang: kein Test importiert ein Innenteil der Grundlagen am Eingang vorbei", ZEITGRENZE, async () => {
  const grundlagen = new Set(GRUNDLAGEN.map(({ baustein }) => baustein));
  const ausTests = (await leseImporte("src", "test")).filter(({ von, nach }) => von.startsWith("test/") && grundlagen.has(bausteinVon(nach)));
  assert.ok(ausTests.length > 0, "kein Test importiert die Grundlagen, der Test prüft nichts");
  const vorbei = ausTests.filter(({ nach }) => !istTestZugang(nach)).map(({ von, nach }) => `${von} → ${nach}`);
  assert.deepEqual(vorbei, [], `diese Importe müssen über den Eingang des Bausteins laufen, erlaubt sind sonst nur testEingaenge und fachlogik in ${KARTE}`);
});
