import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { bausteinPruefung, karteAus, zuordnung } from "../../tools/bausteine.mjs";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { KARTE, echteKarte } from "../helpers/bausteinkarte.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const NUTZER = "src/anrufe/eingang.ts";
const ZEITGRENZE = { timeout: 120_000 };
const GRUNDLAGEN = [
  { baustein: "texte", eingang: "src/i18n/eingang.ts", innen: ["src/i18n/locales.ts"] },
  {
    baustein: "konfiguration",
    eingang: "src/config.ts",
    innen: ["src/boot-guard.ts", "src/konfiguration/betterstack-alarm.ts", "src/konfiguration/minuten-je-tarif.ts"],
  },
  { baustein: "sperrdaten", eingang: "src/sperrdaten/eingang.ts", innen: ["src/restricted-data.ts", "src/sperrdaten/log-maske.ts"] },
];
const NOCH_OFFENE_GRUNDLAGEN = [
  { baustein: "basis", eingang: "src/utils/eingang.ts" },
  { baustein: "begriffe", eingang: "src/begriffe/eingang.ts" },
];
const UMGESTELLT = [
  "src/store/",
  "src/store.js",
  "src/db/",
  "src/i18n/",
  "src/konfiguration/",
  "src/config.ts",
  "src/boot-guard.ts",
  "src/begriffe/",
  "src/anrufe/",
  "src/consult/",
  "src/conversation/",
  "src/billing/",
  "src/nummern/",
  "src/elevenlabs/",
  "src/telephony/",
  "src/mcp/",
  "src/ui/",
];

const roh = echteKarte();
const karte = karteAus(roh);
const bausteinVon = (pfad) => zuordnung(karte, pfad).baustein?.baustein;

function importBefunde(von, nach) {
  const { eingaenge, richtung } = bausteinPruefung(karte, { dateien: [von, nach], importe: [{ von, nach }] });
  return [...eingaenge, ...richtung];
}

async function leseImporteInSrc() {
  const lauf = await skriptLauf(
    "depcruise",
    [join(WURZEL, "node_modules/.bin/depcruise"), "src", "--config", ".dependency-cruiser.cjs", "--output-type", "json"],
    { cwd: WURZEL },
  );
  assert.equal(lauf.status, 0, `depcruise lief nicht durch:\n${lauf.stderr}`);
  const { modules } = JSON.parse(lauf.stdout);
  return modules.flatMap(({ source, dependencies }) => dependencies.map(({ resolved }) => ({ von: source, nach: resolved })));
}

let gelesen;
function importeInSrc() {
  gelesen ??= leseImporteInSrc();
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
      assert.equal(bausteinVon(datei), baustein, `${datei} gehört nicht zu ${baustein}, die Prüfung sähe den Import gar nicht`);
      assert.equal(bausteinVon(eingang), baustein, `${eingang} gehört nicht zu ${baustein}`);
      const zeilen = importBefunde(NUTZER, datei);
      assert.equal(zeilen.length, 1, `erwartet genau einen Befund, bekommen: ${JSON.stringify(zeilen)}`);
      assert.ok(zeilen[0].includes(`ist kein Eingang von ${baustein}`), zeilen[0]);
      assert.deepEqual(importBefunde(NUTZER, eingang), []);
    });
  }
}

test("Grundlagen-Eingang: keine Datei in src/ aus einem anderen Baustein, auch nicht der Start, importiert an den Eingängen der Grundlagen vorbei, auch nicht als Typ", ZEITGRENZE, async () => {
  const importe = await importeInSrc();
  for (const { baustein, eingang } of GRUNDLAGEN) {
    const vonAussen = importe.filter(({ von, nach }) => bausteinVon(nach) === baustein && bausteinVon(von) !== baustein);
    assert.ok(vonAussen.length > 0, `niemand importiert ${baustein}, der Test prüft nichts`);
    const vorbei = vonAussen.filter(({ nach }) => nach !== eingang).map(({ von, nach }) => `${von} → ${nach}`);
    assert.deepEqual(vorbei, [], `diese Importe müssen über ${eingang} laufen`);
  }
});

for (const ort of UMGESTELLT) {
  test(`Grundlagen-Eingang: ${ort} holt Kleinhelfer und Begriffe nur über deren Eingang, auch nicht als Typ daran vorbei`, ZEITGRENZE, async () => {
    const importe = (await importeInSrc()).filter(({ von }) => (ort.endsWith("/") ? von.startsWith(ort) : von === ort));
    const vonAussen = NOCH_OFFENE_GRUNDLAGEN.flatMap(({ baustein, eingang }) =>
      importe.filter(({ von, nach }) => bausteinVon(nach) === baustein && bausteinVon(von) !== baustein).map((kante) => ({ ...kante, eingang })),
    );
    assert.ok(vonAussen.length > 0, `${ort} importiert weder Kleinhelfer noch Begriffe, der Test prüft nichts`);
    const vorbei = vonAussen.filter(({ nach, eingang }) => nach !== eingang).map(({ von, nach, eingang }) => `${von} → ${nach}, richtig: ${eingang}`);
    assert.deepEqual(vorbei, []);
  });
}
