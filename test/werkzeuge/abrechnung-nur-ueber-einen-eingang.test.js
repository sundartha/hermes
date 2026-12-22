import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { bausteinPruefung, karteAus, zuordnung } from "../../tools/bausteine.mjs";
import { echteKarte } from "../helpers/bausteinkarte.js";
import * as begriffeAbrechnung from "../../src/begriffe/abrechnung.ts";
import * as begriffeAnrufPruefung from "../../src/begriffe/anruf-pruefung.ts";
import * as begriffeAnrufZustand from "../../src/begriffe/anruf-zustand.ts";
import * as begriffeAnrufdauer from "../../src/begriffe/anrufdauer.ts";
import * as begriffeAnrufe from "../../src/begriffe/anrufe.ts";
import * as begriffeAppPfad from "../../src/begriffe/app-pfad.ts";
import * as begriffeAusgehenderAnruf from "../../src/begriffe/ausgehender-anruf.ts";
import * as begriffeBootstrapHalt from "../../src/begriffe/bootstrap-halt.ts";
import * as begriffeKontakt from "../../src/begriffe/kontakt.ts";
import * as begriffeKostenUmrechnung from "../../src/begriffe/kosten-umrechnung.ts";
import * as begriffeKostenarten from "../../src/begriffe/kostenarten.ts";
import * as begriffeMandant from "../../src/begriffe/mandant.ts";
import * as begriffeNewsletterLinks from "../../src/begriffe/newsletter-links.ts";
import * as begriffeNummernVergabe from "../../src/begriffe/nummern-vergabe.ts";
import * as begriffeNummern from "../../src/begriffe/nummern.ts";
import * as begriffePeriod from "../../src/begriffe/period.ts";
import * as begriffePlans from "../../src/begriffe/plans.ts";
import * as begriffeProfil from "../../src/begriffe/profil.ts";
import * as begriffeRueckfrage from "../../src/begriffe/rueckfrage.ts";
import * as begriffeRufnummern from "../../src/begriffe/rufnummern.ts";
import * as begriffeSpeicher from "../../src/begriffe/speicher.ts";
import * as begriffeSpracheZeit from "../../src/begriffe/sprache-zeit.ts";
import * as begriffeTtsModelle from "../../src/begriffe/tts-modelle.ts";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const ABRECHNUNG = "abrechnung";
const START = "start";
const EINGANG = "src/billing/eingang.ts";
const EINGANG_FUER_TESTS = "^src/billing/eingang\\.ts$";
const ROUTEN_MUSTER = "^src/routes/[^_/][^/]*\\.[jt]s$";
const ROUTEN_DES_BEREICHS = ["src/routes/api-billing.ts", "src/routes/stripe-webhook.ts"];
const FRUEHERE_TEST_EINGAENGE = [
  "^src/billing/webhook\\.[jt]s$",
  "^src/billing/abo-abgleich\\.[jt]s$",
];
const SELBSTBEDIENUNG = "src/self-service-routes.js";
const INNERE_DATEI = "src/billing/metering.ts";
const DIESE_DATEI = "test/werkzeuge/abrechnung-nur-ueber-einen-eingang.test.js";
const QUELLTEXT = /\.(?:[cm]?js|ts)$/;
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["'`]([^"'`]+)["'`]/g;
const LADESTELLE =
  /(?:\bfrom\b|\bimport\b|\brequire\s*\(|\bpathToFileURL\s*\(|\bnew\s+URL\s*\(|\bjoin\s*\(|\bresolve\s*\()([^\n]*)/g;
const PLATZHALTER = /\$\{[^}]*\}/g;
const ARGUMENTGRENZE = /["'`]\s*,\s*["'`]/g;
const VERKETTUNG = /["'`]\s*\+\s*["'`]/g;
const SRC_PFAD = /(?:^|[^\w.-])src\/([\w./-]+)/g;
const ENDUNGEN = ["", ".ts", ".js"];
const KONFIGURATION = "src/config.ts";
const LADEN_BEIM_AUFRUF = /\bcreateRequire\s*\(/;
const REQUIRE_ZIEL = /\(\s*["'`]([^"'`]+)["'`]\s*\)/g;

const ALTLAST_AUF_MASTER = [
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
  { von: "konfiguration", nach: "start" },
  { von: "posteingang", nach: "anmeldung" },
  { von: "posteingang", nach: "anrufe" },
  { von: "selbstbedienung", nach: "betrieb" },
];

const NUTZT_AUF_MASTER = {
  mcp: ["oberflaeche"],
  nummern: ["abrechnung", "elevenlabs"],
  anmeldung: ["telefonie", "elevenlabs"],
  selbstbedienung: ["abrechnung", "anmeldung"],
  anrufe: ["rueckfrage", "abrechnung", "telefonie", "elevenlabs"],
  elevenlabs: ["anrufe", "abrechnung"],
};

const NAMEN_DER_NUTZER = [
  "stripeBilling",
  "makeMetering",
  "liesRestminuten",
  "recordElevenLabsKostenBelege",
  "runContractEndCleanupSweep",
  "makeStripeWebhookRoute",
  "anrufFuehrtTelnyxSip",
];

const roh = echteKarte();
const karte = karteAus(roh);
const abrechnung = roh.bausteine.find((eintrag) => eintrag.baustein === ABRECHNUNG);
const bausteinVon = (pfad) => zuordnung(karte, pfad).baustein?.baustein;

function befunde(importe) {
  const dateien = [...new Set(importe.flatMap(({ von, nach }) => [von, nach]))];
  return Object.values(bausteinPruefung(karte, { dateien, importe })).filter(Array.isArray).flat();
}

const keinEingangZeilen = (zeilen) =>
  zeilen.filter((zeile) => zeile.includes(`ist kein Eingang von ${ABRECHNUNG}`));

const git = (...argumente) =>
  execFileSync("git", argumente, { cwd: WURZEL, encoding: "utf8" }).split("\n").filter(Boolean);
const ALLE_DATEIEN = [
  ...new Set(
    git("ls-files", "--cached", "--others", "--exclude-standard", "--", "src", "scripts", "test"),
  ),
];
const QUELLDATEIEN = ALLE_DATEIEN.filter((datei) => QUELLTEXT.test(datei));
const VORHANDENE_SRC_DATEIEN = new Set(ALLE_DATEIEN.filter((datei) => datei.startsWith("src/")));
const DATEIEN_DES_BEREICHS = [...VORHANDENE_SRC_DATEIEN].filter(
  (datei) => bausteinVon(datei) === ABRECHNUNG,
);
const FACHLOGIK = (abrechnung.fachlogik ?? []).map((muster) => new RegExp(muster));
const INHALTE = new Map();

function inhalt(datei) {
  if (!INHALTE.has(datei)) INHALTE.set(datei, readFileSync(join(WURZEL, datei), "utf8"));
  return INHALTE.get(datei);
}

function mitEndung(pfad) {
  return (
    ENDUNGEN.map((endung) => pfad + endung).find((kandidat) =>
      VORHANDENE_SRC_DATEIEN.has(kandidat),
    ) ?? pfad
  );
}

function ziel(datei, angabe) {
  if (!angabe.startsWith(".")) return null;
  const neben = normalize(join(dirname(datei), angabe));
  if (neben.startsWith("src/")) return mitEndung(neben);
  const vonWurzel = normalize(angabe);
  return vonWurzel.startsWith("src/") ? mitEndung(vonWurzel) : null;
}

function zusammengesetzt(ausdruck) {
  return ausdruck.replace(PLATZHALTER, "").replace(ARGUMENTGRENZE, "/").replace(VERKETTUNG, "");
}

function geladenePfade(text, vorhanden) {
  const stellen = [...text.matchAll(LADESTELLE)].map(([, rest]) => zusammengesetzt(rest));
  const pfade = stellen.flatMap((stelle) =>
    [...stelle.matchAll(SRC_PFAD)].map(([, rest]) => `src/${rest.replace(/[./]+$/, "")}`),
  );
  return pfade.flatMap((pfad) =>
    ENDUNGEN.map((endung) => pfad + endung)
      .filter((kandidat) => vorhanden.has(kandidat))
      .slice(0, 1),
  );
}

function fuerTestsErlaubt(nach) {
  return ROUTEN_DES_BEREICHS.includes(nach) || FACHLOGIK.some((muster) => muster.test(nach));
}

function amEingangVorbei(datei, pfade) {
  const test = datei.startsWith("test/");
  return pfade.filter(
    (nach) =>
      nach &&
      nach !== EINGANG &&
      bausteinVon(nach) === ABRECHNUNG &&
      !(test && fuerTestsErlaubt(nach)),
  );
}

function ausserhalbDesBereichs(datei) {
  if (datei === DIESE_DATEI) return false;
  if (!datei.startsWith("src/")) return true;
  const baustein = bausteinVon(datei);
  return baustein !== ABRECHNUNG && baustein !== START;
}

const NUTZER = QUELLDATEIEN.filter(ausserhalbDesBereichs);

function importZiele(datei) {
  return [...inhalt(datei).matchAll(IMPORT)].map(([, angabe]) => ziel(datei, angabe));
}

test("Abrechnung-Eingang: der Baustein abrechnung hat in der echten Karte genau den einen Eingang src/billing/eingang.ts", () => {
  assert.deepEqual(
    abrechnung.eingaenge,
    [EINGANG],
    `erwartet genau einen Eingang ${EINGANG}, bekommen: ${JSON.stringify(abrechnung.eingaenge)}`,
  );
});

test("Abrechnung-Eingang: der Eingang src/billing/eingang.ts gehört zum Baustein abrechnung", () => {
  assert.equal(
    bausteinVon(EINGANG),
    ABRECHNUNG,
    `${EINGANG} muss über den Ordner src/billing/ zu abrechnung gehören`,
  );
});

const UMZUG = [
  { frueher: "src/llm-usage.js", jetzt: "src/billing/llm-usage.js" },
  { frueher: "src/elevenlabs/kosten-beleg.ts", jetzt: "src/billing/kosten-beleg.ts" },
];
const QUELLEN_NACH_UMZUG = ["src/billing/", ...ROUTEN_DES_BEREICHS];
const JAVASCRIPT_BESTAND_EINTRAEGE = 104;

test("Abrechnung-Eingang: llm-usage.js und kosten-beleg.ts liegen mit unverändertem Namen unter src/billing/ und nicht mehr am früheren Ort", () => {
  const vorhanden = (pfad) => existsSync(join(WURZEL, pfad));
  const fehlen = UMZUG.map(({ jetzt }) => jetzt).filter((pfad) => !vorhanden(pfad));
  assert.deepEqual(fehlen, [], `diese Dateien fehlen noch unter src/billing/: ${fehlen.join(", ")}`);
  const frueher = UMZUG.map(({ frueher }) => frueher).filter(vorhanden);
  assert.deepEqual(frueher, [], `diese Dateien liegen noch am früheren Ort: ${frueher.join(", ")}`);
});

test("Abrechnung-Eingang: der Baustein abrechnung besteht genau aus src/billing/ und den zwei Routen der Abrechnung", () => {
  assert.deepEqual(
    abrechnung.quellen,
    QUELLEN_NACH_UMZUG,
    `quellen von abrechnung nennt nur ${QUELLEN_NACH_UMZUG.join(", ")}, bekommen: ${JSON.stringify(abrechnung.quellen)}`,
  );
});

test(`Abrechnung-Eingang: javascriptBestand nennt src/billing/llm-usage.js statt src/llm-usage.js, und die Liste behält ${JAVASCRIPT_BESTAND_EINTRAEGE} Einträge`, () => {
  const [llmUsage] = UMZUG;
  assert.ok(
    roh.javascriptBestand.includes(llmUsage.jetzt),
    `javascriptBestand nennt ${llmUsage.jetzt}`,
  );
  assert.equal(
    roh.javascriptBestand.includes(llmUsage.frueher),
    false,
    `javascriptBestand nennt ${llmUsage.frueher} nicht mehr`,
  );
  assert.equal(
    roh.javascriptBestand.length,
    JAVASCRIPT_BESTAND_EINTRAEGE,
    `javascriptBestand behält ${JAVASCRIPT_BESTAND_EINTRAEGE} Einträge`,
  );
});

test("Abrechnung-Eingang: importiert die Selbstbedienung src/billing/metering.ts direkt, meldet die Prüfung genau einmal „ist kein Eingang von abrechnung“", () => {
  const zeilen = keinEingangZeilen(befunde([{ von: SELBSTBEDIENUNG, nach: INNERE_DATEI }]));
  assert.equal(
    zeilen.length,
    1,
    `erwartet genau einen Befund „ist kein Eingang von abrechnung“ für ${SELBSTBEDIENUNG} → ${INNERE_DATEI}, bekommen: ${JSON.stringify(zeilen)}`,
  );
});

test("Abrechnung-Eingang: importiert die Selbstbedienung src/billing/eingang.ts, ist das kein Befund „ist kein Eingang von abrechnung“", () => {
  const zeilen = keinEingangZeilen(befunde([{ von: SELBSTBEDIENUNG, nach: EINGANG }]));
  assert.deepEqual(zeilen, [], `${SELBSTBEDIENUNG} → ${EINGANG} ist erlaubt`);
});

test("Abrechnung-Eingang: testEingaenge nennt src/billing/eingang.ts und nicht mehr webhook und abo-abgleich", () => {
  assert.ok(
    roh.testEingaenge.includes(EINGANG_FUER_TESTS),
    `testEingaenge nennt ${EINGANG_FUER_TESTS}`,
  );
  const frueher = FRUEHERE_TEST_EINGAENGE.filter((muster) => roh.testEingaenge.includes(muster));
  assert.deepEqual(
    frueher,
    [],
    "testEingaenge nennt die Muster für src/billing/webhook.ts und src/billing/abo-abgleich.ts nicht mehr",
  );
});

test("Abrechnung-Eingang: außer dem Routen-Muster öffnet kein Muster in testEingaenge eine andere Datei der Abrechnung für Tests", () => {
  const muster = roh.testEingaenge
    .filter((eintrag) => eintrag !== ROUTEN_MUSTER)
    .map((eintrag) => new RegExp(eintrag));
  const offen = DATEIEN_DES_BEREICHS.filter(
    (datei) => datei !== EINGANG && muster.some((eintrag) => eintrag.test(datei)),
  );
  assert.deepEqual(
    offen,
    [],
    `kein Muster in testEingaenge öffnet eine innere Datei der Abrechnung, offen: ${offen.join(", ")}`,
  );
});

test("Abrechnung-Eingang: ein Test, der src/billing/stripe.ts direkt importiert, hat keinen Test-Zugang, über src/billing/eingang.ts hat er einen", () => {
  const zugang = [
    ...roh.testEingaenge,
    ...roh.bausteine.flatMap((eintrag) => eintrag.fachlogik ?? []),
  ].map((eintrag) => new RegExp(eintrag));
  const offen = (datei) => zugang.some((muster) => muster.test(datei));
  assert.equal(
    offen("src/billing/stripe.ts"),
    false,
    "src/billing/stripe.ts ist für Tests nicht offen",
  );
  assert.equal(offen(EINGANG), true, `${EINGANG} ist für Tests offen`);
});

test("Abrechnung-Eingang: abrechnung nutzt nichts, und die Altlast bekommt kein Paar außerhalb der Liste von master", () => {
  assert.deepEqual(abrechnung.nutzt, [], "abrechnung.nutzt bleibt leer");
  const schluessel = ({ von, nach }) => `${von} → ${nach}`;
  const erlaubt = ALTLAST_AUF_MASTER.map(schluessel);
  const neu = roh.altlast.map(schluessel).filter((paar) => !erlaubt.includes(paar));
  assert.deepEqual(neu, [], `die Altlast-Liste in tools/bausteine.json enthält nur Paare von master, neu: ${neu.join(", ")}`);
});

test("Abrechnung-Eingang: kein Baustein bekommt einen neuen nutzt-Eintrag", () => {
  const neu = roh.bausteine.flatMap(({ baustein, nutzt }) =>
    nutzt
      .filter((eintrag) => !(NUTZT_AUF_MASTER[baustein] ?? []).includes(eintrag))
      .map((eintrag) => `${baustein} → ${eintrag}`),
  );
  assert.deepEqual(neu, [], `erwartet keinen neuen nutzt-Eintrag, neu: ${neu.join(", ")}`);
});

test("Abrechnung-Eingang: kein Code in src/ außerhalb von abrechnung und start, in scripts/ oder test/ importiert eine Datei der Abrechnung außer src/billing/eingang.ts", () => {
  const vorbei = NUTZER.flatMap((datei) =>
    amEingangVorbei(datei, importZiele(datei)).map((nach) => `${datei} → ${nach}`),
  );
  assert.deepEqual(
    vorbei,
    [],
    `erwartet nur Importe über ${EINGANG}, gefunden ${vorbei.length}: ${vorbei.slice(0, 15).join(", ")}`,
  );
});

test("Abrechnung-Eingang: kein Code in src/, scripts/ oder test/ außerhalb des Bereichs lädt eine Datei der Abrechnung über einen zusammengesetzten Pfad am Eingang vorbei", () => {
  const vorbei = NUTZER.flatMap((datei) =>
    amEingangVorbei(datei, geladenePfade(inhalt(datei), VORHANDENE_SRC_DATEIEN)).map(
      (nach) => `${datei} → ${nach}`,
    ),
  );
  assert.deepEqual(
    vorbei,
    [],
    `erwartet nur Ladungen über ${EINGANG}, gefunden ${vorbei.length}: ${vorbei.slice(0, 15).join(", ")}`,
  );
});

const VORHANDEN = new Set([
  EINGANG,
  "src/billing/metering.ts",
  "src/billing/stripe.ts",
  "src/billing/llm-usage.js",
  "src/billing/webhook.ts",
]);

test("Abrechnung-Eingang: ein mit join aus Teilen zusammengesetzter Pfad auf eine Datei der Abrechnung zählt als Ladung am Eingang vorbei", () => {
  const ladung =
    'const modul = await import(pathToFileURL(join(WURZEL, "src", "billing", "metering.ts")).href);';
  assert.deepEqual(amEingangVorbei("scripts/probe.mjs", geladenePfade(ladung, VORHANDEN)), [
    "src/billing/metering.ts",
  ]);
});

test("Abrechnung-Eingang: ein Kindskript mit Platzhalter-Pfad auf src/billing/llm-usage.js zählt als Ladung am Eingang vorbei", () => {
  const kindskript =
    'const skript = `import { bookTokenUsage } from "${WURZEL}/src/billing/llm-usage.js";`;';
  assert.deepEqual(
    amEingangVorbei("test/probe/kind.test.js", geladenePfade(kindskript, VORHANDEN)),
    ["src/billing/llm-usage.js"],
  );
});

test("Abrechnung-Eingang: ein zusammengesetzter Pfad auf den Eingang und ein Pfad als Kartendatum sind keine Ladung am Eingang vorbei", () => {
  const text = [
    'const eingang = pathToFileURL(join(WURZEL, "src", "billing", "eingang.ts")).href;',
    'const DATEIEN = ["src/billing/webhook.ts", "src/elevenlabs/inbound-initiation.ts"];',
  ].join("\n");
  assert.deepEqual(amEingangVorbei("test/probe/text.test.js", geladenePfade(text, VORHANDEN)), []);
});

test("Abrechnung-Eingang: der Eingang reicht die Namen weiter, die die heutigen Nutzer der Abrechnung brauchen", async () => {
  const eingang = await import("../../src/billing/eingang.ts").catch(() => ({}));
  const fehlen = NAMEN_DER_NUTZER.filter((name) => eingang[name] === undefined);
  assert.deepEqual(
    fehlen,
    [],
    `src/billing/eingang.ts reicht diese Namen noch nicht weiter: ${fehlen.join(", ")}`,
  );
});

const BEGRIFFE = "src/begriffe/";
const MODULE_DER_BEGRIFFE = [
  begriffeAbrechnung,
  begriffeAnrufPruefung,
  begriffeAnrufZustand,
  begriffeAnrufdauer,
  begriffeAnrufe,
  begriffeAppPfad,
  begriffeAusgehenderAnruf,
  begriffeBootstrapHalt,
  begriffeKontakt,
  begriffeKostenUmrechnung,
  begriffeKostenarten,
  begriffeMandant,
  begriffeNewsletterLinks,
  begriffeNummernVergabe,
  begriffeNummern,
  begriffePeriod,
  begriffePlans,
  begriffeProfil,
  begriffeRueckfrage,
  begriffeRufnummern,
  begriffeSpeicher,
  begriffeSpracheZeit,
  begriffeTtsModelle,
];
const NAMEN_DER_BEGRIFFE = new Set(MODULE_DER_BEGRIFFE.flatMap((modul) => Object.keys(modul)));

test("Abrechnung-Eingang: der Eingang reicht keinen Namen weiter, den eine Datei unter src/begriffe/ exportiert", async () => {
  const eingang = await import("../../src/billing/eingang.ts").catch(() => null);
  assert.ok(eingang, `${EINGANG} lässt sich laden`);
  const doppelt = Object.keys(eingang).filter((name) => NAMEN_DER_BEGRIFFE.has(name));
  assert.deepEqual(
    doppelt,
    [],
    `reine Begriffe holt man aus ${BEGRIFFE}, nicht über ${EINGANG}: ${doppelt.join(", ")}`,
  );
});

const KIND_FRIST_MS = 120_000;
const KI_MODELL_MIT_PREIS = "claude-haiku-4-5";
const LADEPROBE = `
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
const geladen = [];
registerHooks({ load(url, kontext, weiter) { geladen.push(url); return weiter(url, kontext); } });
const konfigurationGeladen = () => geladen.some((url) => url.endsWith("/${KONFIGURATION}"));
const eingang = await import(pathToFileURL(process.argv[1]).href).catch(() => null);
const nachLaden = konfigurationGeladen();
const kiKosten = eingang?.kiKostenMikroUsd;
const kosten = typeof kiKosten === "function"
  ? kiKosten({ modell: "${KI_MODELL_MIT_PREIS}", eingabeTokens: 1000, cacheSchreibTokens: 0, cacheLeseTokens: 0, ausgabeTokens: 0 })
  : null;
process.stdout.write(JSON.stringify({ geladen: eingang !== null, nachLaden, nachAufruf: konfigurationGeladen(), kosten }));
`;

function ladeprobe() {
  const ausgabe = execFileSync(
    process.execPath,
    ["--input-type=module", "-e", LADEPROBE, join(WURZEL, EINGANG)],
    {
      cwd: WURZEL,
      encoding: "utf8",
      timeout: KIND_FRIST_MS,
    },
  );
  return JSON.parse(ausgabe);
}

test("Abrechnung-Eingang: das Laden von src/billing/eingang.ts lädt src/config.ts nicht", () => {
  const probe = ladeprobe();
  assert.equal(probe.geladen, true, `${EINGANG} lässt sich laden`);
  assert.equal(probe.nachLaden, false, `das Laden von ${EINGANG} lädt ${KONFIGURATION} nicht`);
});

test("Abrechnung-Eingang: erst ein Aufruf, der die KI-Preise braucht, lädt src/config.ts und rechnet mit den Preisen wie heute", () => {
  const probe = ladeprobe();
  assert.equal(
    probe.nachAufruf,
    true,
    `der Aufruf von kiKostenMikroUsd über ${EINGANG} lädt ${KONFIGURATION}`,
  );
  assert.equal(
    typeof probe.kosten,
    "number",
    `kiKostenMikroUsd rechnet für ${KI_MODELL_MIT_PREIS} mit dem Preis aus der Konfiguration`,
  );
});

test("Abrechnung-Eingang: genau eine Datei der Abrechnung lädt die Konfiguration beim Aufruf, und sie lädt nur src/config.ts", () => {
  const beimAufruf = DATEIEN_DES_BEREICHS.filter(
    (datei) => QUELLTEXT.test(datei) && LADEN_BEIM_AUFRUF.test(inhalt(datei)),
  );
  assert.equal(
    beimAufruf.length,
    1,
    `erwartet genau eine Datei der Abrechnung, die die Konfiguration beim Aufruf lädt, gefunden: ${JSON.stringify(beimAufruf)}`,
  );
  const [datei] = beimAufruf;
  const geladen = [...inhalt(datei).matchAll(REQUIRE_ZIEL)].map(([, angabe]) =>
    ziel(datei, angabe),
  );
  assert.ok(geladen.length > 0, `${datei} lädt beim Aufruf ${KONFIGURATION}`);
  assert.deepEqual(
    [...new Set(geladen)],
    [KONFIGURATION],
    `${datei} lädt beim Aufruf nur ${KONFIGURATION}`,
  );
});

const SPEICHER = "src/store.js";
const AUSGEHEND = "src/elevenlabs/outbound.js";
const OHNE_SPEICHER = [
  AUSGEHEND,
  "src/elevenlabs/registry.ts",
  "src/elevenlabs/inbound-initiation.ts",
  "src/routes/webhooks-elevenlabs-init.ts",
  "src/route-policy.js",
  "scripts/iel-geheimnisse.mjs",
  "scripts/push-elevenlabs.mjs",
  "scripts/anruf-probe/anrufer.mjs",
];
const VERBOTENE_ZIELE = [EINGANG, SPEICHER];
const NICHT_BEIM_LADEN = new Set(["type-only", "dynamic-import"]);
const GROSSE_AUSGABE = 268_435_456;
const BEIM_AUFRUF = "dynamic-import";
const FASSADE_BEIM_AUFRUF = "../billing/eingang.ts";

let ladeGraph;
let alleKanten;

function graphBeimLaden() {
  if (ladeGraph !== undefined) return ladeGraph;
  const ausgabe = execFileSync(
    join(WURZEL, "node_modules/.bin/depcruise"),
    [
      "src",
      ...OHNE_SPEICHER.filter((datei) => datei.startsWith("scripts/")),
      "--config",
      ".dependency-cruiser.cjs",
      "--output-type",
      "json",
    ],
    { cwd: WURZEL, encoding: "utf8", maxBuffer: GROSSE_AUSGABE, timeout: KIND_FRIST_MS },
  );
  const { modules } = JSON.parse(ausgabe);
  alleKanten = new Map(modules.map(({ source, dependencies }) => [source, dependencies]));
  ladeGraph = new Map(
    modules.map(({ source, dependencies }) => [
      source,
      dependencies
        .filter(({ dependencyTypes }) => !dependencyTypes.some((art) => NICHT_BEIM_LADEN.has(art)))
        .map(({ resolved }) => resolved),
    ]),
  );
  return ladeGraph;
}

function kettenBeimLaden(start, ziele) {
  const herkunft = new Map([[start, null]]);
  const offen = [start];
  const treffer = [];
  while (offen.length > 0) {
    const datei = offen.shift();
    for (const nach of graphBeimLaden().get(datei) ?? []) {
      if (herkunft.has(nach)) continue;
      herkunft.set(nach, datei);
      if (ziele.includes(nach)) treffer.push(ladeKette(herkunft, nach));
      else offen.push(nach);
    }
  }
  return treffer;
}

function ladeKette(herkunft, ende) {
  const glieder = [];
  for (let datei = ende; datei; datei = herkunft.get(datei)) glieder.unshift(datei);
  return glieder.join(" -> ");
}

test("Abrechnung-Eingang: die statische Laufzeit-Hülle von src/billing/eingang.ts enthält src/store.js (Gegenprobe für die Hüllen ohne Speicher)", () => {
  const ketten = kettenBeimLaden(EINGANG, [SPEICHER]);
  assert.equal(
    ketten.length,
    1,
    `das Laden von ${EINGANG} lädt ${SPEICHER}, sonst prüft die Hülle ohne Speicher nichts`,
  );
});

for (const datei of OHNE_SPEICHER) {
  test(`Abrechnung-Eingang: das Laden von ${datei} lädt weder src/billing/eingang.ts noch src/store.js`, () => {
    assert.ok(graphBeimLaden().has(datei), `${datei} liegt im Baum`);
    const ketten = kettenBeimLaden(datei, VERBOTENE_ZIELE);
    assert.deepEqual(
      ketten,
      [],
      `${datei} lädt beim Laden die Fassade oder den Speicher:\n${ketten.join("\n")}`,
    );
  });
}

test("Abrechnung-Eingang: src/elevenlabs/outbound.js holt die Fassade erst beim Aufruf per import() mit festem Text und importiert keine Datei der Abrechnung statisch", () => {
  const statisch = (graphBeimLaden().get(AUSGEHEND) ?? []).filter(
    (nach) => bausteinVon(nach) === ABRECHNUNG,
  );
  assert.deepEqual(statisch, [], `${AUSGEHEND} importiert diese Dateien der Abrechnung beim Laden`);
  const beimAufruf = (alleKanten.get(AUSGEHEND) ?? []).filter(
    ({ module, resolved, dependencyTypes }) =>
      module === FASSADE_BEIM_AUFRUF &&
      resolved === EINGANG &&
      dependencyTypes.includes(BEIM_AUFRUF),
  );
  assert.equal(
    beimAufruf.length,
    1,
    `${AUSGEHEND} holt die Kostenbelege per import("${FASSADE_BEIM_AUFRUF}") mit festem Text beim Sichern des Anbieter-Ergebnisses`,
  );
});

const NAMEN_MIT_WIRKUNG_NUR_IM_BEREICH = [
  "attemptContractEndCleanup",
  "activatePaidTenant",
  "verifyStripeSignature",
  "attemptCancellationMailConfirm",
  "ensureCustomer",
  "customerMatches",
  "runPriceDriftSweep",
];
const FESTE_LISTE_REINER_NAMEN = [
  "PLAN_SLUGS",
  "PREIS_URTEIL",
  "priceDriftBucket",
  "EL_BELEG_ABLEHNUNG",
  "EL_BELEG_QUELLE",
  "buildCancellationMailText",
];
const FESTE_BEISPIELE = "test/abrechnung/betraege-feste-beispiele.test.js";
const RECHENFUNKTION_DER_BEISPIELE = /\brechenfunktion\(\s*["'`](\w+)["'`]/g;
const BENANNTE_IMPORTE =
  /\b(?:import|export)\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["'`]([^"'`]+)["'`]|\{([^}]*)\}\s*=\s*await\s+import\s*\(\s*["'`]([^"'`]+)["'`]\s*\)/g;

function quellname(teil) {
  const ohneTyp = teil.trim().replace(/^type\s+/, "");
  const [name] = ohneTyp.split(/\s+as\s+|\s*:\s*/);
  return name.trim();
}

function namenInKlammern(liste) {
  return liste.split(",").map(quellname).filter(Boolean);
}

function nutzerDerAbrechnung(datei) {
  if (datei.startsWith("scripts/")) return true;
  return datei.startsWith("src/") && bausteinVon(datei) !== ABRECHNUNG;
}

function namenAusDerAbrechnung(datei) {
  return [...inhalt(datei).matchAll(BENANNTE_IMPORTE)].flatMap(
    ([, klammer, angabe, zerlegt, dynamisch]) => {
      const nach = ziel(datei, angabe ?? dynamisch);
      return nach && bausteinVon(nach) === ABRECHNUNG ? namenInKlammern(klammer ?? zerlegt) : [];
    },
  );
}

function genutzteNamen() {
  const ausDemDienst = QUELLDATEIEN.filter(nutzerDerAbrechnung).flatMap(namenAusDerAbrechnung);
  const ausDenBeispielen = [...inhalt(FESTE_BEISPIELE).matchAll(RECHENFUNKTION_DER_BEISPIELE)].map(
    ([, name]) => name,
  );
  return new Set([...ausDemDienst, ...ausDenBeispielen, ...FESTE_LISTE_REINER_NAMEN]);
}

test("Abrechnung-Eingang: die Fassade reicht die sieben Namen mit Wirkung, die nur Tests an Innenteile binden, nicht weiter", async () => {
  const eingang = await import("../../src/billing/eingang.ts");
  const nochDa = NAMEN_MIT_WIRKUNG_NUR_IM_BEREICH.filter((name) => name in eingang);
  assert.deepEqual(
    nochDa,
    [],
    `${EINGANG} reicht diese Namen noch weiter, obwohl der Dienst sie außerhalb der Abrechnung nicht nutzt: ${nochDa.join(", ")}`,
  );
});

test("Abrechnung-Eingang: jeder Name der Fassade hat einen Nutzer außerhalb der Abrechnung, steht im Test mit festen Beispielen oder in der festen Liste", async () => {
  const eingang = await import("../../src/billing/eingang.ts");
  const genutzt = genutzteNamen();
  const ohneNutzer = Object.keys(eingang).filter((name) => !genutzt.has(name));
  assert.deepEqual(
    ohneNutzer,
    [],
    `${EINGANG} reicht Namen weiter, die außerhalb der Abrechnung niemand importiert und die weder in ${FESTE_BEISPIELE} noch in der festen Liste stehen: ${ohneNutzer.join(", ")}`,
  );
});

test("Abrechnung-Eingang: ein Name, den nur Tests über die Fassade holen, zählt nicht als genutzt, ein Name aus import() unter src/ schon", () => {
  const genutzt = genutzteNamen();
  assert.equal(genutzt.has("ensureCustomer"), false, "ensureCustomer nutzt außerhalb der Abrechnung nur ein Test");
  assert.equal(
    genutzt.has("recordElevenLabsKostenBelege"),
    true,
    "src/elevenlabs/outbound.js holt recordElevenLabsKostenBelege per import()",
  );
  assert.equal(genutzt.has("makePriceDriftWatch"), true, "src/server.js importiert makePriceDriftWatch");
});
