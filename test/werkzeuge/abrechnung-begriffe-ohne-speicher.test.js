import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { karteAus, zuordnung } from "../../tools/bausteine.mjs";
import { echteKarte } from "../helpers/bausteinkarte.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const ABRECHNUNG = "abrechnung";
const BEGRIFFE = "begriffe";
const UMZUG = [
  { frueher: "src/billing/kostenarten.ts", jetzt: "src/begriffe/kostenarten.ts" },
  { frueher: "src/plans.ts", jetzt: "src/begriffe/plans.ts" },
  { frueher: "src/billing/period.ts", jetzt: "src/begriffe/period.ts" },
];
const FRUEHERE_PFADE = UMZUG.map(({ frueher }) => frueher);
const NEUE_PFADE = UMZUG.map(({ jetzt }) => jetzt);
const TIEFE_DATEIEN = ["src/store.js", "src/config.ts", "src/audit-store.js", "src/durable-audit.js"];
const TIEFE_ORDNER = ["src/store/", "src/db/", "src/konfiguration/", "src/begriffe/"];
const QUELLTEXT = /\.(?:[cm]?js|ts)$/;
const GROSSE_AUSGABE = 268_435_456;
const ALTLAST_MASTER = [
  { von: "abrechnung", nach: "anmeldung" },
  { von: "abrechnung", nach: "anrufe" },
  { von: "abrechnung", nach: "selbstbedienung" },
  { von: "anmeldung", nach: "abrechnung" },
  { von: "anmeldung", nach: "anrufe" },
  { von: "anmeldung", nach: "betrieb" },
  { von: "anmeldung", nach: "selbstbedienung" },
  { von: "anmeldung", nach: "start" },
  { von: "basis", nach: "konfiguration" },
  { von: "basis", nach: "sperrdaten" },
  { von: "konfiguration", nach: "anrufe" },
  { von: "konfiguration", nach: "start" },
  { von: "posteingang", nach: "anmeldung" },
  { von: "posteingang", nach: "anrufe" },
  { von: "selbstbedienung", nach: "betrieb" },
  { von: "speicher", nach: "abrechnung" },
  { von: "speicher", nach: "anrufe" },
  { von: "texte", nach: "anrufe" },
];
const GESTRICHENE_ALTLAST = { von: "speicher", nach: "abrechnung" };
const NUTZT_MASTER = {
  start: [],
  basis: [],
  begriffe: [],
  konfiguration: [],
  speicher: [],
  texte: [],
  oberflaeche: [],
  mcp: ["oberflaeche"],
  mail: [],
  sperrdaten: [],
  betrieb: [],
  rueckfrage: [],
  posteingang: [],
  abrechnung: [],
  nummern: ["abrechnung", "elevenlabs"],
  anmeldung: ["telefonie", "elevenlabs"],
  selbstbedienung: ["abrechnung", "anmeldung"],
  anrufe: ["rueckfrage", "abrechnung", "telefonie", "elevenlabs"],
  telefonie: [],
  elevenlabs: ["anrufe", "abrechnung"],
};
const BEGRIFFE_MASTER = {
  quellen: ["src/begriffe/", "src/telephony/stt-profile.ts"],
  eingaenge: "alle",
  nutzt: [],
  fachlogik: ["^src/begriffe/", "^src/telephony/stt-profile\\.[jt]s$"],
};
const UNTERDRUECKUNGEN = "eslint-suppressions.json";

const roh = echteKarte();
const karte = karteAus(roh);
const bausteinEintrag = (name) => roh.bausteine.find((eintrag) => eintrag.baustein === name);
const abrechnung = bausteinEintrag(ABRECHNUNG);
const bausteinVon = (pfad) => zuordnung(karte, pfad).baustein?.baustein;
const vorhanden = (pfad) => existsSync(join(WURZEL, pfad));
const altlastSchluessel = ({ von, nach }) => `${von} → ${nach}`;

const AUSGESCHLOSSENE_ARTEN = new Set(["type-only", "dynamic-import"]);

let laufzeitGraph;

function echterLaufzeitGraph() {
  if (laufzeitGraph !== undefined) return laufzeitGraph;
  const lauf = spawnSync(join(WURZEL, "node_modules/.bin/depcruise"), ["src", "--config", ".dependency-cruiser.cjs", "--output-type", "json"], { cwd: WURZEL, encoding: "utf8", maxBuffer: GROSSE_AUSGABE });
  const { modules } = JSON.parse(lauf.stdout);
  laufzeitGraph = new Map(modules.map(({ source, dependencies }) => [
    source,
    dependencies.filter(({ dependencyTypes }) => !dependencyTypes.some((art) => AUSGESCHLOSSENE_ARTEN.has(art))).map(({ resolved }) => resolved),
  ]));
  return laufzeitGraph;
}

function kettenInDieAbrechnung(startDateien) {
  const herkunft = new Map(startDateien.map((datei) => [datei, null]));
  const offen = startDateien.filter((datei) => bausteinVon(datei) !== ABRECHNUNG);
  const treffer = startDateien.filter((datei) => bausteinVon(datei) === ABRECHNUNG);
  while (offen.length > 0) {
    const datei = offen.shift();
    for (const nach of echterLaufzeitGraph().get(datei) ?? []) {
      if (bausteinVon(nach) === ABRECHNUNG) {
        treffer.push(`${kette(herkunft, datei)} -> ${nach}`);
        continue;
      }
      if (herkunft.has(nach)) continue;
      herkunft.set(nach, datei);
      offen.push(nach);
    }
  }
  return treffer;
}

function kette(herkunft, ende) {
  const glieder = [];
  for (let datei = ende; datei; datei = herkunft.get(datei)) glieder.unshift(datei);
  return glieder.join(" -> ");
}

function tiefeStartdateien() {
  const dateien = [...echterLaufzeitGraph().keys()];
  return dateien.filter((datei) => TIEFE_DATEIEN.includes(datei) || (QUELLTEXT.test(datei) && TIEFE_ORDNER.some((ordner) => datei.startsWith(ordner))));
}

test("Abrechnungsbegriffe: Kostenarten, Tarifkatalog und Abrechnungszeitraum liegen unter src/begriffe/, gehören zu begriffe und liegen nicht mehr am früheren Ort", () => {
  assert.deepEqual(NEUE_PFADE.filter((pfad) => !vorhanden(pfad)), [], "diese Begriffsdateien fehlen noch unter src/begriffe/");
  assert.deepEqual(FRUEHERE_PFADE.filter(vorhanden), [], "an diesen früheren Pfaden darf keine Datei mehr liegen");
  const fremd = NEUE_PFADE.filter((pfad) => bausteinVon(pfad) !== BEGRIFFE).map((pfad) => `${pfad} gehört zu ${bausteinVon(pfad)}`);
  assert.deepEqual(fremd, [], "die verlegten Begriffsdateien gehören über src/begriffe/ zu begriffe");
});

test("Abrechnungsbegriffe: eingaenge, quellen und fachlogik von abrechnung nennen keinen der drei früheren Pfade", () => {
  const eingaenge = Array.isArray(abrechnung.eingaenge) ? abrechnung.eingaenge : [];
  assert.deepEqual(FRUEHERE_PFADE.filter((pfad) => eingaenge.includes(pfad)), [], "eingaenge von abrechnung nennt einen früheren Pfad");
  assert.deepEqual(FRUEHERE_PFADE.filter((pfad) => abrechnung.quellen.includes(pfad)), [], "quellen von abrechnung nennt einen früheren Pfad");
  const muster = (abrechnung.fachlogik ?? []).map((eintrag) => new RegExp(eintrag));
  const getroffen = FRUEHERE_PFADE.filter((pfad) => muster.some((eintrag) => eintrag.test(pfad)));
  assert.deepEqual(getroffen, [], "ein fachlogik-Muster von abrechnung trifft noch einen früheren Pfad");
});

test("Abrechnungsbegriffe: die Karte wird nicht gelockert: Altlast ist die von master ohne speicher → abrechnung, kein neuer nutzt-Eintrag, begriffe unverändert", () => {
  const erwartet = ALTLAST_MASTER.filter((eintrag) => altlastSchluessel(eintrag) !== altlastSchluessel(GESTRICHENE_ALTLAST)).map(altlastSchluessel);
  assert.deepEqual(roh.altlast.map(altlastSchluessel).sort(), erwartet.sort(), "altlast ist die von master ohne speicher → abrechnung");
  const neu = roh.bausteine.flatMap(({ baustein, nutzt }) =>
    nutzt.filter((ziel) => !(NUTZT_MASTER[baustein] ?? []).includes(ziel)).map((ziel) => `${baustein} → ${ziel}`));
  assert.deepEqual(neu, [], "kein Baustein bekommt einen neuen nutzt-Eintrag");
  assert.deepEqual(abrechnung.nutzt, []);
  const begriffe = bausteinEintrag(BEGRIFFE);
  assert.deepEqual(
    { quellen: begriffe.quellen, eingaenge: begriffe.eingaenge, nutzt: begriffe.nutzt, fachlogik: begriffe.fachlogik },
    BEGRIFFE_MASTER,
    "der Eintrag begriffe bleibt wie auf master",
  );
});

test("Abrechnungsbegriffe: eslint-suppressions.json hat weder einen Eintrag für src/plans.ts noch für src/begriffe/plans.ts", () => {
  const unterdrueckungen = JSON.parse(readFileSync(join(WURZEL, UNTERDRUECKUNGEN), "utf8"));
  const schluessel = ["src/plans.ts", "src/begriffe/plans.ts"].filter((pfad) => Object.hasOwn(unterdrueckungen, pfad));
  assert.deepEqual(schluessel, [], "der Tarifkatalog ist ohne Unterdrückung lintfrei");
});

test("Abrechnungsbegriffe: die statische Laufzeit-Hülle von Speicher, Konfiguration, Audit, Migration und Begriffen enthält keine Datei der Abrechnung", () => {
  const ketten = kettenInDieAbrechnung(tiefeStartdateien());
  assert.deepEqual(ketten, [], `tiefe Bausteine laden die Abrechnung, ${ketten.length} Ketten:\n${ketten.slice(0, 10).join("\n")}`);
});
