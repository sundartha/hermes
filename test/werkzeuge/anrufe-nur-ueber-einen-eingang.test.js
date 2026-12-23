import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import tseslint from "typescript-eslint";

import { bausteinPruefung, karteAus, zuordnung } from "../../tools/bausteine.mjs";
import { echteKarte, fachlogikMuster, testZugangsMuster } from "../helpers/bausteinkarte.js";
import { wortNurInOhneDatei } from "../helpers/wort-nur-in-ohne-datei.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const ANRUFE = "anrufe";
const EINGANG = "src/anrufe/eingang.ts";
const EINGANG_FUER_TESTS = "^src/anrufe/eingang\\.ts$";
const MCP_NUTZER = "src/mcp/status.ts";
const INNERE_DATEI = "src/anrufe/texte-erzeugen.ts";
const KIND_FRIST_MS = 120_000;
const GROSSE_AUSGABE = 268_435_456;

const NUTZER_DES_EINGANGS = [
  "src/mcp/anruf-ergebnis.ts",
  "src/mcp/gateway.ts",
  "src/mcp/status.ts",
  "src/mcp/widget-beschriftungen.ts",
  "src/inbox-entry.ts",
];

const NAMEN_DES_EINGANGS = [
  "BUDGET_FAILURE_REASON",
  "CAP_FAILURE_REASON",
  "E164_FORMAT_ERROR",
  "EL_BINDING_AFTER_ANSWER_MS",
  "EL_BRIDGE_START_DEADLINE_MS",
  "EL_DIAL_RING_TIMEOUT_S",
  "EL_MIN_CONVERSATION_MS",
  "EL_RUECKFALL_QUELLE",
  "GATE_ERROR_GRUND",
  "INBOUND_EL_GRUND",
  "RUECKFALL_ENTSCHEIDUNG",
  "SPRECHPFAD",
  "aeussereRestfristMs",
  "ausgehendeRueckfallEntscheidungFuer",
  "beendeAnruf",
  "billThunk",
  "classifySprechpfad",
  "elBegruessungslautUrl",
  "elBeinAnchors",
  "elFehlersatzDirektiven",
  "elRueckfallAnchors",
  "elRueckfallUrl",
  "elUebergabeDirektiven",
  "elevenLabsHangUpAction",
  "ergebnisSchreiben",
  "ergebnisZustand",
  "erzeugeAbrechnungsverfolgung",
  "erzeugeTexte",
  "hangUpAction",
  "hangUpForCall",
  "incomingAnchors",
  "isSubstantialCallerText",
  "isTrunkZeroFormatError",
  "legeAnrufAuf",
  "leitungsplatzAblehnung",
  "logInboundPath",
  "makeCallFinish",
  "makeCallLifecycle",
  "makeFristenLauf",
  "makeInboundBridges",
  "makeOutageWatch",
  "makeOutboundGates",
  "meldeBetreiberAlarm",
  "meldeBetreiberNotiz",
  "meldeVollBefund",
  "msSeitAnnahme",
  "msSeitBindung",
  "placeCallHopFristMs",
  "platformAlertSender",
  "pruefeUebersetzung",
  "reattachActiveCall",
  "reportSystematicOutage",
  "resolveBootstrapAlertSender",
  "rueckfallEntscheidungFuer",
  "runAlertChannelSelfTest",
  "runOutageRecoverySweep",
  "runOutboundGates",
  "runPlatformHoldEscalationSweep",
  "sendBootstrapAlertSms",
  "sendFailSoftAlertSms",
  "sendeVorfall",
  "starteFristenTakt",
  "statusAnchors",
  "terminLage",
  "umleitenOderAuflegen",
  "vermerkeUebergabeGescheitert",
  "vorspannAnchors",
];

const MCP = "mcp";
const TEXTERZEUGUNG = "src/anrufe/texte-erzeugen.ts";
const REGEL_MODULWEITE_SAMMLUNG = "hermes/modulweite-sammlung";
const BESTAND_MODULWEITE_SAMMLUNG = "tools/basis/modulweite-sammlung.json";
const MCP_DATEIEN_MIT_WERTEN_AUS_ANRUFE = ["src/mcp/anruf-ergebnis.ts", "src/mcp/gateway.ts"];
const NUTZER_DER_TEXTERZEUGUNG_IN_MCP = [
  "src/mcp/status.ts",
  "src/mcp/widget-beschriftungen.ts",
  "src/mcp/anruf-lesen.ts",
  "src/mcp/anruf-starten.ts",
];
const DIENSTE_DER_TEXTERZEUGUNG = ["texteFuer", "zusammenfassungIn"];

const GESTRICHENE_EINGAENGE = [
  "src/anrufe/texte-erzeugen.ts",
  "src/telephony/anruf-fristen.ts",
  "src/telephony/ergebnis-zustand.ts",
  "src/claude.js",
  "src/llm.js",
  "src/llm/registry.ts",
  "src/telephony/call-termination.ts",
  "src/telephony/fristen-lauf.ts",
  "src/telephony/outbound-gates.ts",
  "src/telephony/outage-report.ts",
  "src/telephony/anruf-abgleich.ts",
  "src/telephony/alert-sms.ts",
  "src/anrufe/start/anrufstart.ts",
  "src/elevenlabs/inbound-rueckfall.ts",
  "src/routes/webhooks-elevenlabs-init.ts",
  "src/telephony/anruf-abschluss.ts",
];

const INNENTEILE_NUR_UEBER_DEN_EINGANG = [
  "src/anrufe/inbound-bridges.ts",
  "src/anrufe/inbound-rueckfall.ts",
  "src/anrufe/inbound-uebergabe-gescheitert.ts",
  "src/anrufe/alert-sms.ts",
  "src/anrufe/call-finish.ts",
  "src/anrufe/call-lifecycle.ts",
  "src/anrufe/call-termination.ts",
  "src/anrufe/fristen-lauf.ts",
  "src/anrufe/inbound-path.ts",
  "src/anrufe/outage-report.ts",
  "src/anrufe/outbound-gates.ts",
  "src/anrufe/reattach.ts",
  "src/anrufe/webhook-idempotenz.ts",
];

const REST_DES_SPRACHAGENTEN = ["src/llm/", "src/tts/", "src/research/", "src/llm.js", "src/claude.js", "src/precall-briefing.js"];

const ANBIETER_AUSGEHEND = "src/elevenlabs/outbound.js";
const ANRUFABSCHLUSS = "src/anrufe/anruf-abschluss.ts";

const OHNE_IMPORT_AUS_ANRUFE = ["src/billing/price-drift-watch.ts", "src/wiring/web-login.js", "src/routes/stripe-webhook.ts"];

const ALTLAST_NACH_DEN_BEGRIFFEN = [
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

const GESTRICHENE_ALTLAST = [
  { von: "speicher", nach: "anrufe" },
  { von: "texte", nach: "anrufe" },
  { von: "konfiguration", nach: "anrufe" },
  { von: "anmeldung", nach: "anrufe" },
  { von: "abrechnung", nach: "anrufe" },
];
const altlastSchluessel = ({ von, nach }) => `${von} → ${nach}`;

const NUTZT_AUF_MASTER = {
  mcp: ["oberflaeche"],
  nummern: ["abrechnung", "elevenlabs"],
  anmeldung: ["telefonie", "elevenlabs"],
  selbstbedienung: ["abrechnung", "anmeldung"],
  anrufe: ["rueckfrage", "abrechnung", "telefonie", "elevenlabs"],
  elevenlabs: ["anrufe", "abrechnung"],
};

const START = "start";
const ELEVENLABS = "elevenlabs";
const DARF_HINEIN = new Set([ANRUFE, START]);
const AUSNAHME_BELEG_SKRIPT = "scripts/iel-geheimnisse-belege.mjs → src/tts/synth.ts";
const AGENT_STIMME = "src/elevenlabs/agent-stimme.ts";
const AGENT_KONFIGURATION = "src/elevenlabs/elevenlabs-agent-config.ts";
const AGENT_VORLAGE_UMZUG = [
  { frueher: "src/conversation/agent-stimme.ts", jetzt: AGENT_STIMME },
  { frueher: "src/conversation/elevenlabs-agent-config.ts", jetzt: AGENT_KONFIGURATION },
];

const roh = echteKarte();
const karte = karteAus(roh);
const anrufe = roh.bausteine.find((eintrag) => eintrag.baustein === ANRUFE);
const elevenlabs = roh.bausteine.find((eintrag) => eintrag.baustein === ELEVENLABS);
const bausteinVon = (pfad) => zuordnung(karte, pfad).baustein?.baustein;

function befunde(importe) {
  const dateien = [...new Set(importe.flatMap(({ von, nach }) => [von, nach]))];
  return Object.values(bausteinPruefung(karte, { dateien, importe })).filter(Array.isArray).flat();
}

const keinEingangZeilen = (zeilen) =>
  zeilen.filter((zeile) => zeile.includes(`ist kein Eingang von ${ANRUFE}`));

function importZiele(dateien = NUTZER_DES_EINGANGS) {
  const ausgabe = execFileSync(
    join(WURZEL, "node_modules/.bin/depcruise"),
    [
      ...dateien,
      "--config",
      ".dependency-cruiser.cjs",
      "--output-type",
      "json",
    ],
    { cwd: WURZEL, encoding: "utf8", maxBuffer: GROSSE_AUSGABE, timeout: KIND_FRIST_MS },
  );
  const { modules } = JSON.parse(ausgabe);
  return modules
    .filter(({ source }) => dateien.some((pfad) => (pfad.endsWith("/") ? source.startsWith(pfad) : source === pfad)))
    .flatMap(({ source, dependencies }) =>
      dependencies.map(({ resolved, dependencyTypes }) => ({
        von: source,
        nach: resolved,
        nurTyp: dependencyTypes.includes("type-only"),
      })),
    );
}

const quellenVon = (name) => roh.bausteine.find((eintrag) => eintrag.baustein === name).quellen;

test("Anrufe-Eingang: src/anrufe/eingang.ts ist der einzige Eingang von anrufe", () => {
  assert.deepEqual(anrufe.eingaenge, [EINGANG], `eingaenge von anrufe nennt genau ${EINGANG}`);
});

test("Anrufe-Eingang: der Eingang src/anrufe/eingang.ts gehört zum Baustein anrufe", () => {
  assert.equal(
    bausteinVon(EINGANG),
    ANRUFE,
    `${EINGANG} muss über den Ordner src/anrufe/ zu anrufe gehören`,
  );
});

test("Anrufe-Eingang: importiert src/mcp/status.ts src/anrufe/texte-erzeugen.ts direkt, meldet die Prüfung genau einmal „ist kein Eingang von anrufe“", () => {
  const zeilen = keinEingangZeilen(befunde([{ von: MCP_NUTZER, nach: INNERE_DATEI }]));
  assert.equal(
    zeilen.length,
    1,
    `erwartet genau einen Befund „ist kein Eingang von anrufe“ für ${MCP_NUTZER} → ${INNERE_DATEI}, bekommen: ${JSON.stringify(zeilen)}`,
  );
});

test("Anrufe-Eingang: importiert src/mcp/status.ts src/anrufe/eingang.ts, ist das kein Befund „ist kein Eingang von anrufe“", () => {
  const zeilen = keinEingangZeilen(befunde([{ von: MCP_NUTZER, nach: EINGANG }]));
  assert.deepEqual(zeilen, [], `${MCP_NUTZER} → ${EINGANG} ist erlaubt`);
});

test("Anrufe-Eingang: die vier MCP-Dateien und der Posteingang importieren aus anrufe nur über src/anrufe/eingang.ts, call-result und failure-reason kommen aus src/begriffe/", () => {
  const vorbei = importZiele()
    .filter(
      ({ nach }) => nach !== EINGANG && bausteinVon(nach) === ANRUFE,
    )
    .map(({ von, nach }) => `${von} → ${nach}`);
  assert.deepEqual(vorbei, [], `erwartet nur Importe über ${EINGANG}, gefunden: ${vorbei.join(", ")}`);
});

test("Anrufe-Eingang: die Einträge, die danach außerhalb von anrufe und start keinen Nutzer mehr haben, stehen nicht mehr in eingaenge", () => {
  const noch = GESTRICHENE_EINGAENGE.filter((pfad) => anrufe.eingaenge.includes(pfad));
  assert.deepEqual(noch, [], `diese Einträge stehen noch in eingaenge von anrufe: ${noch.join(", ")}`);
});

test("Anrufe-Eingang: testEingaenge nennt src/anrufe/eingang.ts", () => {
  assert.ok(
    roh.testEingaenge.includes(EINGANG_FUER_TESTS),
    `testEingaenge nennt ${EINGANG_FUER_TESTS}`,
  );
});

test("Anrufe-Eingang: kein Muster in testEingaenge öffnet ein Innenteil, das Tests nur über src/anrufe/eingang.ts erreichen", () => {
  const muster = roh.testEingaenge.map((eintrag) => new RegExp(eintrag));
  const offen = INNENTEILE_NUR_UEBER_DEN_EINGANG.filter((pfad) => muster.some((eintrag) => eintrag.test(pfad)));
  assert.deepEqual(offen, [], `testEingaenge in tools/bausteine.json öffnet noch: ${offen.join(", ")}`);
});

test("Anrufe-Eingang: kein Test importiert die Innenteile von Anrufstart, Prüfung vor dem Anruf, Fristen, Beenden, Ergebnis und Meldungen direkt, die Namen kommen aus src/anrufe/eingang.ts", () => {
  const fehlen = INNENTEILE_NUR_UEBER_DEN_EINGANG.filter((pfad) => !vorhanden(pfad));
  assert.deepEqual(fehlen, [], `diese Pfade gibt es nicht mehr, dann prüft dieser Test nichts; neuen Pfad eintragen: ${fehlen.join(", ")}`);
  const vorbei = importZiele(["test/"])
    .filter(({ nach }) => INNENTEILE_NUR_UEBER_DEN_EINGANG.includes(nach))
    .map(({ von, nach }) => `${von} → ${nach}`);
  assert.deepEqual(vorbei, [], `Tests holen diese Namen aus ${EINGANG}; daran vorbei: ${vorbei.join(", ")}`);
});

test("Anrufe-Eingang: Tests erreichen vom Bereich Anrufe ohne den Rest des Sprachagenten nur Test-Zugänge und Fachlogik aus tools/bausteine.json", () => {
  const erlaubt = [...testZugangsMuster(roh), ...fachlogikMuster(roh, ANRUFE)];
  const zumRest = (pfad) => REST_DES_SPRACHAGENTEN.some((quelle) => pfad.startsWith(quelle));
  const kanten = importZiele(["test/"]).filter(({ nach }) => bausteinVon(nach) === ANRUFE && !zumRest(nach));
  assert.ok(kanten.some(({ nach }) => nach === EINGANG), `kein Test importiert ${EINGANG}, dann prüft dieser Test nichts`);
  const vorbei = kanten
    .filter(({ nach }) => !erlaubt.some((muster) => muster.test(nach)))
    .map(({ von, nach }) => `${von} → ${nach}`);
  assert.deepEqual(vorbei, [], `Tests holen Namen aus dem Bereich Anrufe über ${EINGANG}; daran vorbei: ${vorbei.join(", ")}`);
});

test("Anrufe-Eingang: die Altlast bekommt kein neues Paar, und speicher → anrufe, texte → anrufe, konfiguration → anrufe, anmeldung → anrufe und abrechnung → anrufe sind gestrichen", () => {
  const erlaubt = ALTLAST_NACH_DEN_BEGRIFFEN.map(altlastSchluessel);
  const paare = roh.altlast.map(altlastSchluessel);
  const neu = paare.filter((paar) => !erlaubt.includes(paar));
  assert.deepEqual(neu, [], `altlast enthält nur Paare aus der bisherigen Liste, neu: ${neu.join(", ")}`);
  const noch = GESTRICHENE_ALTLAST.map(altlastSchluessel).filter((paar) => paare.includes(paar));
  assert.deepEqual(noch, [], `diese Altlast-Paare sind gestrichen, stehen aber noch in altlast: ${noch.join(", ")}`);
});

test("Anrufe-Eingang: die Preisdrift-Wache, der Web-Login und der Stripe-Webhook importieren nichts aus dem Baustein anrufe, auch keinen Typ", () => {
  const kanten = importZiele(OHNE_IMPORT_AUS_ANRUFE)
    .filter(({ nach }) => bausteinVon(nach) === ANRUFE)
    .map(({ von, nach, nurTyp }) => `${von} → ${nach}${nurTyp ? " (nur Typ)" : ""}`);
  assert.deepEqual(
    kanten,
    [],
    `Meldefunktionen, Anruf-Abgleich und Aktivierungsalarm kommen übergeben aus start, nicht importiert; gefunden: ${kanten.join(", ")}`,
  );
});

test("Anrufe-Eingang: der ausgehende ElevenLabs-Weg bekommt den Anrufabschluss übergeben und importiert ihn weder direkt noch über den Eingang", () => {
  const kanten = importZiele([ANBIETER_AUSGEHEND])
    .filter(({ nach }) => nach === ANRUFABSCHLUSS || nach === EINGANG)
    .map(({ von, nach }) => `${von} → ${nach}`);
  assert.deepEqual(kanten, [], `beendeAnruf und ergebnisSchreiben kommen übergeben aus start, nicht importiert; gefunden: ${kanten.join(", ")}`);
});

test("Anrufe-Eingang: unter src/ und scripts/ führt von außen nur src/anrufe/eingang.ts in den Bereich, einzige Ausnahme ist das Beleg-Skript mit der Sprachausgabe", () => {
  const vorbei = importZiele(["src/", "scripts/"])
    .filter(({ von, nach }) => bausteinVon(nach) === ANRUFE && nach !== EINGANG && !DARF_HINEIN.has(bausteinVon(von)))
    .map(({ von, nach }) => `${von} → ${nach}`);
  assert.deepEqual(
    vorbei,
    [AUSNAHME_BELEG_SKRIPT],
    `wer etwas aus dem Bereich Anrufe braucht, importiert ${EINGANG}; hier stehen alle Importe daran vorbei`,
  );
});

test("Anrufe-Eingang: keine Datei des Bausteins elevenlabs importiert etwas aus anrufe, auch keinen Typ", () => {
  const kanten = importZiele(["src/"])
    .filter(({ von, nach }) => bausteinVon(von) === ELEVENLABS && bausteinVon(nach) === ANRUFE)
    .map(({ von, nach, nurTyp }) => `${von} → ${nach}${nurTyp ? " (nur Typ)" : ""}`);
  assert.deepEqual(kanten, [], `elevenlabs bekommt, was es aus anrufe braucht, beim Aufbau übergeben; gefunden: ${kanten.join(", ")}`);
});

test("Anrufe-Eingang: elevenlabs nutzt in der Karte nur abrechnung", () => {
  assert.deepEqual(elevenlabs.nutzt, ["abrechnung"], "elevenlabs → anrufe ist nicht mehr erlaubt");
});

test("Anrufe-Eingang: die Agent-Vorlage liegt bei elevenlabs, und src/conversation/ gehört nicht mehr zu anrufe", () => {
  for (const { frueher, jetzt } of AGENT_VORLAGE_UMZUG) {
    assert.ok(vorhanden(jetzt), `${jetzt} fehlt am neuen Ort`);
    assert.equal(vorhanden(frueher), false, `${frueher} liegt noch am früheren Ort, auch keine Weiterleitung ist erlaubt`);
    assert.equal(bausteinVon(jetzt), ELEVENLABS, `${jetzt} gehört zu elevenlabs`);
  }
  assert.equal(anrufe.quellen.includes("src/conversation/"), false, "quellen von anrufe nennt src/conversation/ nicht mehr");
});

test("Anrufe-Eingang: von der Agent-Vorlage ist nur elevenlabs-agent-config.ts ein Eingang von elevenlabs, agent-stimme.ts ist dort Fachlogik", () => {
  const alsEingang = AGENT_VORLAGE_UMZUG.map(({ jetzt }) => jetzt).filter((pfad) => elevenlabs.eingaenge.includes(pfad));
  assert.deepEqual(alsEingang, [AGENT_KONFIGURATION], "die Sprachausgabe holt die Stimme über diesen einen Eingang");
  assert.ok(
    fachlogikMuster(roh, ELEVENLABS).some((muster) => muster.test(AGENT_STIMME)),
    `fachlogik von elevenlabs nennt ${AGENT_STIMME}`,
  );
  const nochBeiAnrufe = AGENT_VORLAGE_UMZUG.flatMap(({ frueher, jetzt }) => [frueher, jetzt]).filter((pfad) =>
    fachlogikMuster(roh, ANRUFE).some((muster) => muster.test(pfad)),
  );
  assert.deepEqual(nochBeiAnrufe, [], "fachlogik von anrufe nennt die Agent-Vorlage nicht mehr");
});

test("Anrufe-Eingang: kein Baustein bekommt einen neuen nutzt-Eintrag", () => {
  const neu = roh.bausteine.flatMap(({ baustein, nutzt }) =>
    nutzt
      .filter((eintrag) => !(NUTZT_AUF_MASTER[baustein] ?? []).includes(eintrag))
      .map((eintrag) => `${baustein} → ${eintrag}`),
  );
  assert.deepEqual(neu, [], `erwartet keinen neuen nutzt-Eintrag, neu: ${neu.join(", ")}`);
});

test("Anrufe-Eingang: der Eingang reicht genau die Namen weiter, die MCP, Posteingang und Tests aus anrufe brauchen", async () => {
  const eingang = await import("../../src/anrufe/eingang.ts").catch(() => ({}));
  assert.deepEqual(
    Object.keys(eingang).toSorted(),
    NAMEN_DES_EINGANGS,
    `${EINGANG} reicht genau ${NAMEN_DES_EINGANGS.join(", ")} weiter`,
  );
});

test("Anrufe-Eingang: erzeugeTexte aus dem Eingang baut je Aufruf ein eigenes Objekt mit texteFuer und zusammenfassungIn", async () => {
  const { erzeugeTexte } = await import("../../src/anrufe/eingang.ts").catch(() => ({}));
  assert.equal(typeof erzeugeTexte, "function", `${EINGANG} reicht die Erzeugerfunktion erzeugeTexte weiter`);
  const erstes = erzeugeTexte();
  const zweites = erzeugeTexte();
  for (const name of DIENSTE_DER_TEXTERZEUGUNG) {
    assert.equal(typeof erstes?.[name], "function", `das Objekt aus erzeugeTexte() hat die Funktion ${name}`);
  }
  assert.notEqual(erstes, zweites, "jeder Aufruf von erzeugeTexte() baut ein neues Objekt, kein geteiltes Modulobjekt");
});

test("Anrufe-Eingang: erzeugeAbrechnungsverfolgung aus dem Eingang baut je Aufruf eine eigene Verfolgung, deren Warten genau auf ihre laufenden Abrechnungen wartet", async () => {
  const { erzeugeAbrechnungsverfolgung } = await import("../../src/anrufe/eingang.ts").catch(() => ({}));
  assert.equal(typeof erzeugeAbrechnungsverfolgung, "function", `${EINGANG} reicht die Erzeugerfunktion erzeugeAbrechnungsverfolgung weiter`);
  const verfolgung = erzeugeAbrechnungsverfolgung();
  const andere = erzeugeAbrechnungsverfolgung();
  assert.notEqual(verfolgung, andere, "jeder Aufruf von erzeugeAbrechnungsverfolgung() baut ein neues Objekt, kein geteiltes Modulobjekt");
  const abrechnung = Promise.withResolvers();
  const stand = { abgerechnet: false };
  await verfolgung.terminateAndBillCall({
    persistEnd: () => null,
    bill: () => abrechnung.promise.then(() => {
      stand.abgerechnet = true;
    }),
    callId: "call_verfolgt",
  });
  await andere.warteAufOffeneAbrechnungen();
  assert.equal(stand.abgerechnet, false, "eine andere Verfolgung wartet nicht auf die Abrechnung dieser Verfolgung");
  const gewartet = verfolgung.warteAufOffeneAbrechnungen();
  abrechnung.resolve();
  await gewartet;
  assert.equal(stand.abgerechnet, true, "das Warten der Verfolgung kehrt erst nach ihrer laufenden Abrechnung zurück");
});

test("Anrufe-Eingang: die MCP-Werkzeuge bekommen die Texterzeugung übergeben und laden den Eingang dafür höchstens als Typ", () => {
  const mcpDateien = quellenVon(MCP);
  const mitWert = importZiele(mcpDateien)
    .filter(({ von, nach, nurTyp }) => bausteinVon(von) === MCP && nach === EINGANG && !nurTyp)
    .map(({ von }) => von)
    .filter((von) => !MCP_DATEIEN_MIT_WERTEN_AUS_ANRUFE.includes(von));
  assert.deepEqual(
    mitWert,
    [],
    `außer ${MCP_DATEIEN_MIT_WERTEN_AUS_ANRUFE.join(" und ")} lädt keine Datei von mcp ${EINGANG} als Wert, so erzeugt keine ein eigenes Objekt der Texterzeugung; gefunden: ${mitWert.join(", ")}`,
  );
  const ohneUebergabe = importZiele(NUTZER_DER_TEXTERZEUGUNG_IN_MCP)
    .filter(({ nach, nurTyp }) => nach === EINGANG && !nurTyp)
    .map(({ von }) => von);
  assert.deepEqual(ohneUebergabe, [], `${NUTZER_DER_TEXTERZEUGUNG_IN_MCP.join(", ")} laden ${EINGANG} höchstens als Typ`);
});

test("Anrufe-Eingang: src/anrufe/texte-erzeugen.ts hat keine modulweite Map und kein modulweites Set, auch wenn die Regel für src/anrufe/** gilt", async () => {
  const eslint = new ESLint({
    cwd: WURZEL,
    overrideConfig: {
      files: ["src/anrufe/**/*.ts"],
      rules: { [REGEL_MODULWEITE_SAMMLUNG]: ["error", { bestand: BESTAND_MODULWEITE_SAMMLUNG }] },
    },
  });
  const [ergebnis] = await eslint.lintFiles([join(WURZEL, TEXTERZEUGUNG)]);
  const meldungen = ergebnis.messages
    .filter((meldung) => meldung.ruleId === REGEL_MODULWEITE_SAMMLUNG)
    .map((meldung) => `${TEXTERZEUGUNG}:${String(meldung.line)}`);
  assert.deepEqual(
    meldungen,
    [],
    `die laufenden Übersetzungen, Zusammenfassungen und Sperrzeiten leben im Objekt aus erzeugeTexte(), nicht auf Modulebene; gefunden: ${meldungen.join(", ")}`,
  );
});

const BEGRIFFS_UMZUG = [
  { frueher: "src/telephony/failure-reason.ts", jetzt: "src/begriffe/failure-reason.ts" },
  { frueher: "src/telephony/sip-call-id.ts", jetzt: "src/begriffe/sip-call-id.ts" },
  { frueher: "src/telephony/number-denylist.ts", jetzt: "src/begriffe/number-denylist.ts" },
  { frueher: "src/call-memory.ts", jetzt: "src/begriffe/call-memory.ts" },
  { frueher: "src/call-result.ts", jetzt: "src/begriffe/call-result.ts" },
  { frueher: "src/elevenlabs/inbound-bridge-state.ts", jetzt: "src/begriffe/inbound-bridge-state.ts" },
  { frueher: "src/elevenlabs/inbound-path-decision.ts", jetzt: "src/begriffe/inbound-path-decision.ts" },
  { frueher: "src/llm/provider.ts", jetzt: "src/begriffe/llm-provider.ts" },
  { frueher: "src/anrufe/start/anrufstart.ts", jetzt: "src/begriffe/anrufstart.ts" },
  { frueher: "src/telephony/ergebnis-oder-null.ts", jetzt: "src/utils/ergebnis-oder-null.ts" },
];
const BEGRIFFE_ANRUFE = "src/begriffe/anrufe.ts";
const BEGRIFFE = "begriffe";
const BASIS = "basis";
const KONSTANTEN_UMZUG = ["INBOUND_PATH", "ELEVENLABS_INIT_PATH", "INIT_TOKEN_HEADER", "EL_BEGRUESSUNGSLAUT_PFAD"];
const KONSTANTEN_DER_ROUTE = ["ELEVENLABS_INIT_PATH", "INIT_TOKEN_HEADER"];
const OHNE_KANTE_IN_ANRUFE = [
  "src/store/",
  "src/store.js",
  "src/config.ts",
  "src/konfiguration/",
  "src/i18n/",
  "src/route-policy.js",
];
const LADEN_OHNE_EINGANG = [
  "src/store.js",
  "src/config.ts",
  "src/i18n/failure-reason-texts.ts",
  "src/route-policy.js",
  "src/elevenlabs/registry.ts",
];
const NICHT_BEIM_LADEN = new Set(["type-only", "dynamic-import"]);
const WEICHE = "src/begriffe/inbound-path-decision.ts";
const REGEL_WORT_NUR_IN = "hermes/wort-nur-in";
const TRUNK_BELEG = "trunk-beleg-felder";
const vorhanden = (pfad) => existsSync(join(WURZEL, pfad));

test("Anrufe-Eingang: die reinen Anruf-Begriffe liegen mit unverändertem Dateinamen unter src/begriffe/, ergebnis-oder-null unter src/utils/, und nicht mehr am früheren Ort", () => {
  const fehlen = BEGRIFFS_UMZUG.map(({ jetzt }) => jetzt).filter((pfad) => !vorhanden(pfad));
  assert.deepEqual(fehlen, [], `diese Dateien fehlen noch am neuen Ort: ${fehlen.join(", ")}`);
  const frueher = BEGRIFFS_UMZUG.map(({ frueher }) => frueher).filter(vorhanden);
  assert.deepEqual(frueher, [], `diese Dateien liegen noch am früheren Ort, auch keine Weiterleitung: ${frueher.join(", ")}`);
});

test("Anrufe-Eingang: die Begriffsdateien gehören zum Baustein begriffe, ergebnis-oder-null zu basis", () => {
  const falsch = BEGRIFFS_UMZUG.filter(({ jetzt }) => bausteinVon(jetzt) !== (jetzt.startsWith("src/begriffe/") ? BEGRIFFE : BASIS)).map(
    ({ jetzt }) => `${jetzt} → ${bausteinVon(jetzt)}`,
  );
  assert.deepEqual(falsch, [], `die verschobenen Dateien liegen außerhalb von anrufe: ${falsch.join(", ")}`);
});

test("Anrufe-Eingang: INBOUND_PATH, ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER und EL_BEGRUESSUNGSLAUT_PFAD kommen aus src/begriffe/anrufe.ts mit denselben Werten", async () => {
  const begriffe = await import("../../src/begriffe/anrufe.ts");
  const fehlen = KONSTANTEN_UMZUG.filter((name) => begriffe[name] === undefined);
  assert.deepEqual(fehlen, [], `${BEGRIFFE_ANRUFE} exportiert diese Konstanten noch nicht: ${fehlen.join(", ")}`);
  assert.equal(begriffe.ELEVENLABS_INIT_PATH, "/webhooks/elevenlabs/init", "der Pfad des Init-Webhooks bleibt gleich");
});

test("Anrufe-Eingang: die Init-Route exportiert ELEVENLABS_INIT_PATH und INIT_TOKEN_HEADER nicht, nur src/begriffe/anrufe.ts liefert sie", async () => {
  const route = await import("../../src/anrufe/routen/webhooks-elevenlabs-init.ts");
  const nochExportiert = KONSTANTEN_DER_ROUTE.filter((name) => route[name] !== undefined);
  assert.deepEqual(
    nochExportiert,
    [],
    `src/anrufe/routen/webhooks-elevenlabs-init.ts exportiert diese Konstanten noch, sie kommen nur aus ${BEGRIFFE_ANRUFE}: ${nochExportiert.join(", ")}`,
  );
  assert.equal(typeof route.makeElevenLabsInitWebhookRoutes, "function", `${INIT_ROUTE} liefert die Route`);
});

const INIT_ROUTE = "src/anrufe/routen/webhooks-elevenlabs-init.ts";
const QUELLE_DER_WEITERLEITUNG = "/^(\\.\\.\\/)+begriffe\\/anrufe\\.ts$/";
const FRUEHERE_ORTE_DER_KONSTANTEN = [
  "src/anrufe/inbound-path.ts",
  "src/anrufe/inbound-rueckfall.ts",
];
const NAMEN_DER_KONSTANTEN = `/^(${KONSTANTEN_UMZUG.join("|")})$/`;
const DEFINIERT = "definiert";
const WEITERGEREICHT = "weitergereicht";
const WEITERGEREICHT_AUS_BEGRIFFEN = "weitergereicht aus src/begriffe/anrufe.ts";
const ALLES_WEITERGEREICHT = "export * weitergereicht";
const IMPORTIERT_AUS_BEGRIFFEN = "importiert aus src/begriffe/anrufe.ts";

async function stellenDerKonstanten() {
  const eslint = new ESLint({
    cwd: WURZEL,
    overrideConfig: {
      files: [INIT_ROUTE, ...FRUEHERE_ORTE_DER_KONSTANTEN],
      rules: {
        "no-restricted-syntax": [
          "error",
          {
            selector: `:matches(VariableDeclarator, FunctionDeclaration, ClassDeclaration, TSEnumDeclaration)[id.name=${NAMEN_DER_KONSTANTEN}]`,
            message: DEFINIERT,
          },
          {
            selector: `ExportSpecifier[exported.name=${NAMEN_DER_KONSTANTEN}]`,
            message: WEITERGEREICHT,
          },
          {
            selector: `ExportNamedDeclaration[source.value=${QUELLE_DER_WEITERLEITUNG}] > ExportSpecifier[exported.name=${NAMEN_DER_KONSTANTEN}]`,
            message: WEITERGEREICHT_AUS_BEGRIFFEN,
          },
          { selector: "ExportAllDeclaration", message: ALLES_WEITERGEREICHT },
          {
            selector: `ImportDeclaration[source.value=${QUELLE_DER_WEITERLEITUNG}] > ImportSpecifier[imported.name=${NAMEN_DER_KONSTANTEN}]`,
            message: IMPORTIERT_AUS_BEGRIFFEN,
          },
        ],
      },
    },
  });
  const ergebnisse = await eslint.lintFiles(
    [INIT_ROUTE, ...FRUEHERE_ORTE_DER_KONSTANTEN].map((pfad) => join(WURZEL, pfad)),
  );
  return new Map(
    ergebnisse.map(({ filePath, messages }) => [
      filePath.slice(WURZEL.length),
      messages
        .filter(({ ruleId }) => ruleId === "no-restricted-syntax")
        .map(({ message, line }) => ({ art: message, zeile: line })),
    ]),
  );
}

test("Anrufe-Eingang: INBOUND_PATH und EL_BEGRUESSUNGSLAUT_PFAD werden am früheren Ort weder definiert noch weitergereicht", async () => {
  const stellen = await stellenDerKonstanten();
  const funde = FRUEHERE_ORTE_DER_KONSTANTEN.flatMap((pfad) =>
    (stellen.get(pfad) ?? [])
      .filter(({ art }) => art !== IMPORTIERT_AUS_BEGRIFFEN)
      .map(({ art, zeile }) => `${pfad}:${String(zeile)} ${art}`),
  );
  assert.deepEqual(
    funde,
    [],
    `die Konstanten stehen nur in ${BEGRIFFE_ANRUFE}; gefunden: ${funde.join(", ")}`,
  );
});

test("Anrufe-Eingang: die Init-Route definiert ELEVENLABS_INIT_PATH und INIT_TOKEN_HEADER nicht selbst, reicht sie nicht weiter und importiert beide aus src/begriffe/anrufe.ts", async () => {
  const stellen = (await stellenDerKonstanten()).get(INIT_ROUTE) ?? [];
  const verboten = stellen
    .filter(({ art }) => art !== IMPORTIERT_AUS_BEGRIFFEN && art !== WEITERGEREICHT_AUS_BEGRIFFEN)
    .map(({ art, zeile }) => `${INIT_ROUTE}:${String(zeile)} ${art}`);
  assert.deepEqual(
    verboten,
    [],
    `${INIT_ROUTE} definiert die Konstanten nicht selbst und reicht sie nicht weiter, auch nicht mit export *; gefunden: ${verboten.join(", ")}`,
  );
  const importiert = stellen.filter(({ art }) => art === IMPORTIERT_AUS_BEGRIFFEN);
  assert.equal(
    importiert.length,
    KONSTANTEN_DER_ROUTE.length,
    `${INIT_ROUTE} importiert ${KONSTANTEN_DER_ROUTE.join(" und ")} aus ${BEGRIFFE_ANRUFE}`,
  );
});

const QUELLDATEIEN = ["src/**/*.js", "src/**/*.ts"];
const BEGRIFFE_ANRUFE_ALS_QUELLE = "/begriffe\\/anrufe(\\.ts|\\.js)?$/";
const BEGRIFFE_RUECKFRAGE = "src/begriffe/rueckfrage.ts";
const BEGRIFFE_RUECKFRAGE_ALS_QUELLE = "/begriffe\\/rueckfrage(\\.ts|\\.js)?$/";
const WERKZEUGNAME_DER_RUECKFRAGE = "/^GET_CONSULT_TOOL_NAME$/";

async function zweiteStellen({ ort, alsQuelle, namen }) {
  const eslint = new ESLint({
    cwd: WURZEL,
    overrideConfigFile: true,
    overrideConfig: [
      { ignores: [ort] },
      { files: ["src/**/*.ts"], languageOptions: { parser: tseslint.parser } },
      {
        files: QUELLDATEIEN,
        linterOptions: { reportUnusedDisableDirectives: "off", noInlineConfig: true },
        rules: {
          "no-restricted-syntax": [
            "error",
            {
              selector: `:matches(VariableDeclarator, FunctionDeclaration, ClassDeclaration, TSEnumDeclaration)[id.name=${namen}]`,
              message: DEFINIERT,
            },
            {
              selector: `ExportSpecifier[exported.name=${namen}]`,
              message: WEITERGEREICHT,
            },
            {
              selector: `ExportAllDeclaration[source.value=${alsQuelle}]`,
              message: ALLES_WEITERGEREICHT,
            },
          ],
        },
      },
    ],
  });
  const ergebnisse = await eslint.lintFiles(QUELLDATEIEN);
  return ergebnisse.flatMap(({ filePath, messages }) =>
    messages
      .filter(({ ruleId }) => ruleId === "no-restricted-syntax")
      .map(({ message, line }) => `${filePath.slice(WURZEL.length)}:${String(line)} ${message}`),
  );
}

test("Anrufe-Eingang: keine Datei unter src/ außer src/begriffe/anrufe.ts definiert INBOUND_PATH, ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER oder EL_BEGRUESSUNGSLAUT_PFAD oder reicht sie weiter, auch nicht mit export *", async () => {
  const funde = await zweiteStellen({ ort: BEGRIFFE_ANRUFE, alsQuelle: BEGRIFFE_ANRUFE_ALS_QUELLE, namen: NAMEN_DER_KONSTANTEN });
  assert.deepEqual(
    funde,
    [],
    `die Konstanten stehen nur in ${BEGRIFFE_ANRUFE} und werden nirgends sonst exportiert; gefunden: ${funde.join(", ")}`,
  );
});

test("Anrufe-Eingang: der Werkzeugname der Rückfrage steht nur in src/begriffe/rueckfrage.ts und heißt für den Sprachagenten weiter get_consult", async () => {
  const { GET_CONSULT_TOOL_NAME } = await import("../../src/begriffe/rueckfrage.ts");
  assert.equal(GET_CONSULT_TOOL_NAME, "get_consult", `${BEGRIFFE_RUECKFRAGE} exportiert GET_CONSULT_TOOL_NAME mit dem Namen, den der Sprachagent aufruft`);
  const funde = await zweiteStellen({ ort: BEGRIFFE_RUECKFRAGE, alsQuelle: BEGRIFFE_RUECKFRAGE_ALS_QUELLE, namen: WERKZEUGNAME_DER_RUECKFRAGE });
  assert.deepEqual(funde, [], `GET_CONSULT_TOOL_NAME wird nur in ${BEGRIFFE_RUECKFRAGE} definiert und nirgends weitergereicht; gefunden: ${funde.join(", ")}`);
});

test("Anrufe-Eingang: eingaenge von anrufe nennt keine der verschobenen Dateien mehr", () => {
  const noch = BEGRIFFS_UMZUG.flatMap(({ frueher, jetzt }) => [frueher, jetzt]).filter((pfad) => anrufe.eingaenge.includes(pfad));
  assert.deepEqual(noch, [], `diese verschobenen Dateien stehen noch in eingaenge von anrufe: ${noch.join(", ")}`);
});

test("Anrufe-Eingang: kein Muster in fachlogik von anrufe nennt eine der verschobenen Dateien", () => {
  const muster = (anrufe.fachlogik ?? []).map((eintrag) => new RegExp(eintrag));
  const noch = BEGRIFFS_UMZUG.flatMap(({ frueher, jetzt }) => [frueher, jetzt]).filter((pfad) =>
    muster.some((eintrag) => eintrag.test(pfad)),
  );
  assert.deepEqual(noch, [], `diese verschobenen Dateien trifft noch ein fachlogik-Muster von anrufe: ${noch.join(", ")}`);
});

test("Anrufe-Eingang: Speicher, Konfiguration, Texte und route-policy importieren nichts mehr aus dem Baustein anrufe, auch nicht als Typ", () => {
  const kanten = importZiele(OHNE_KANTE_IN_ANRUFE)
    .filter(({ nach }) => bausteinVon(nach) === ANRUFE)
    .map(({ von, nach }) => `${von} → ${nach}`);
  assert.deepEqual(kanten, [], `erwartet keine Kante in den Baustein anrufe, gefunden: ${kanten.join(", ")}`);
});

let ladeGraph;

function graphBeimLaden() {
  if (ladeGraph !== undefined) return ladeGraph;
  const ausgabe = execFileSync(
    join(WURZEL, "node_modules/.bin/depcruise"),
    ["src", "--config", ".dependency-cruiser.cjs", "--output-type", "json"],
    { cwd: WURZEL, encoding: "utf8", maxBuffer: GROSSE_AUSGABE, timeout: KIND_FRIST_MS },
  );
  ladeGraph = new Map(
    JSON.parse(ausgabe).modules.map(({ source, dependencies }) => [
      source,
      dependencies
        .filter(({ dependencyTypes }) => !dependencyTypes.some((art) => NICHT_BEIM_LADEN.has(art)))
        .map(({ resolved }) => resolved),
    ]),
  );
  return ladeGraph;
}

function laedtBeimLaden(start, ziel) {
  const gesehen = new Set([start]);
  const offen = [start];
  while (offen.length > 0) {
    for (const nach of graphBeimLaden().get(offen.shift()) ?? []) {
      if (nach === ziel) return true;
      if (gesehen.has(nach)) continue;
      gesehen.add(nach);
      offen.push(nach);
    }
  }
  return false;
}

for (const datei of LADEN_OHNE_EINGANG) {
  test(`Anrufe-Eingang: das Laden von ${datei} lädt src/anrufe/eingang.ts nicht`, () => {
    assert.ok(graphBeimLaden().has(datei), `${datei} liegt im Baum`);
    assert.equal(laedtBeimLaden(datei, EINGANG), false, `das Laden von ${datei} lädt ${EINGANG} nicht`);
  });
}

test("Anrufe-Eingang: in der Weiche src/begriffe/inbound-path-decision.ts dürfen die Beleg-Felder des Inbound-Trunks stehen", async () => {
  assert.ok(vorhanden(WEICHE), `${WEICHE} liegt unter src/begriffe/`);
  const [ergebnis] = await new ESLint({ cwd: WURZEL }).lintFiles([join(WURZEL, WEICHE)]);
  const befunde = ergebnis.messages
    .filter((meldung) => meldung.ruleId === REGEL_WORT_NUR_IN && meldung.message.startsWith(`${TRUNK_BELEG}:`))
    .map((meldung) => `${WEICHE}:${String(meldung.line)}`);
  assert.deepEqual(befunde, [], `trunk-beleg-felder nennt die Weiche am neuen Ort in nurIn; gemeldet: ${befunde.join(", ")}`);
});

const ROUTEN_ORDNER = "src/anrufe/routen/";
const FRUEHERER_ROUTEN_ORDNER = "src/routes/";
const HILFSDATEI_DER_ROUTEN = "_call-request.ts";
const ROUTEN = ["api-calls.ts", "api-read.ts", "voice.ts", "webhooks-elevenlabs-init.ts", "webhooks-elevenlabs.ts"];
const ROUTEN_FUER_TESTS = "^src/anrufe/routen/[^_/][^/]*\\.[jt]s$";
const WAEHLENDE_ROUTE = `${ROUTEN_ORDNER}api-calls.ts`;
const DARF_NICHT_WAEHLEN = [
  `${FRUEHERER_ROUTEN_ORDNER}api-calls.ts`,
  `${ROUTEN_ORDNER}voice.ts`,
  `${ROUTEN_ORDNER}webhooks-elevenlabs.ts`,
  EINGANG,
];
const WAHLWEGE = [
  { aufruf: "originateCall", sperre: "anruf-starten" },
  { aufruf: "originateElevenLabsCall", sperre: "anruf-starten" },
  { aufruf: "originateViaCallControl", sperre: "tote-wahlwege" },
];

test("Anrufe-Eingang: die Anruf-Routen liegen unter src/anrufe/routen/, und unter src/routes/ liegt auch keine Weiterleitung", () => {
  const dateien = [...ROUTEN, HILFSDATEI_DER_ROUTEN];
  const fehlen = dateien.map((name) => ROUTEN_ORDNER + name).filter((pfad) => !vorhanden(pfad));
  assert.deepEqual(fehlen, [], `diese Dateien fehlen noch am neuen Ort: ${fehlen.join(", ")}`);
  const frueher = dateien.map((name) => FRUEHERER_ROUTEN_ORDNER + name).filter(vorhanden);
  assert.deepEqual(frueher, [], `diese Dateien liegen noch am früheren Ort: ${frueher.join(", ")}`);
});

test("Anrufe-Eingang: die Anruf-Routen gehören über den Ordner src/anrufe/ zu anrufe, quellen nennt keine Datei unter src/routes/", () => {
  const einzeln = anrufe.quellen.filter((quelle) => quelle.startsWith(FRUEHERER_ROUTEN_ORDNER) || quelle.startsWith(ROUTEN_ORDNER));
  assert.deepEqual(einzeln, [], `quellen von anrufe nennt noch einzelne Routen: ${einzeln.join(", ")}`);
  const falsch = ROUTEN.map((name) => ROUTEN_ORDNER + name).filter((pfad) => bausteinVon(pfad) !== ANRUFE);
  assert.deepEqual(falsch, [], `diese Routen gehören nicht zu anrufe: ${falsch.join(", ")}`);
});

test("Anrufe-Eingang: Tests erreichen jede Anruf-Route unter src/anrufe/routen/, ihre Hilfsdatei nicht", () => {
  assert.ok(roh.testEingaenge.includes(ROUTEN_FUER_TESTS), `testEingaenge nennt ${ROUTEN_FUER_TESTS}`);
  const offen = (name) => testZugangsMuster(roh).some((muster) => muster.test(ROUTEN_ORDNER + name));
  assert.deepEqual(ROUTEN.filter((name) => !offen(name)), [], "jede Route ist ein Test-Zugang");
  assert.equal(offen(HILFSDATEI_DER_ROUTEN), false, `${HILFSDATEI_DER_ROUTEN} ist kein Test-Zugang`);
});

for (const { aufruf, sperre } of WAHLWEGE) {
  const quelltext = `export const a = (anbieter) => anbieter.${aufruf}();\n`;
  const meldungen = async (datei) =>
    (await wortNurInOhneDatei(datei, quelltext)).filter(({ message }) => message.startsWith(`${sperre}:`));

  test(`Anrufe-Eingang: ${aufruf} außerhalb von ${WAEHLENDE_ROUTE} meldet ESLint und nennt diese Datei als einzigen Ort zum Wählen (SEC-P6)`, async () => {
    for (const datei of DARF_NICHT_WAEHLEN) {
      const gefunden = await meldungen(datei);
      assert.equal(gefunden.length, 1, `${datei} darf keinen Anruf starten, sonst laufen die Sperren vor dem Anruf nicht`);
      assert.ok(gefunden[0].message.includes(WAEHLENDE_ROUTE), `die Meldung zeigt auf ${WAEHLENDE_ROUTE}: ${gefunden[0].message}`);
    }
  });
}

test(`Anrufe-Eingang: ${WAEHLENDE_ROUTE} darf Anrufe starten`, async () => {
  const gefunden = await wortNurInOhneDatei(
    WAEHLENDE_ROUTE,
    "export const a = (anbieter) => [anbieter.originateCall(), anbieter.originateElevenLabsCall()];\n",
  );
  assert.deepEqual(gefunden.map(({ message }) => message), [], "die Anrufroute ist der eine erlaubte Ort");
});

const ANRUFE_ORDNER = "src/anrufe/";
const UEBRIGE_ANRUFDATEIEN = [
  ...["call-duration", "callee-is-owner", "diagnostic-retention"].map((name) => ({ frueher: `src/${name}.ts`, name })),
  ...[
    "inbound-bridges",
    "inbound-fristen",
    "inbound-rueckfall",
    "inbound-uebergabe-gescheitert",
    "outbound-weg",
    "vorspann-ablauf",
    "vorspann-ablauf-typen",
    "vorspann-bruecke",
    "vorspann-fristen",
    "vorspann-ohne-zustand",
  ].map((name) => ({ frueher: `src/elevenlabs/${name}.ts`, name })),
  ...[
    "alert-sms",
    "anruf-abgleich",
    "anruf-abschluss",
    "anruf-fristen",
    "anruf-vorlauf",
    "antwortdauer",
    "call-dedup",
    "call-finish",
    "call-lifecycle",
    "call-termination",
    "ende-anspruch",
    "ergebnis-zustand",
    "fristen-lauf",
    "gates-bestanden",
    "inbound-path",
    "outage-classes",
    "outage-detection",
    "outage-report",
    "outbound-config-soll",
    "outbound-gates",
    "reattach",
    "sprechpfad",
    "vorfall-koerper",
    "webhook-idempotenz",
  ].map((name) => ({ frueher: `src/telephony/${name}.ts`, name })),
].map(({ frueher, name }) => ({ frueher, jetzt: `${ANRUFE_ORDNER}${name}.ts` }));
const VORFALL_KOERPER = `${ANRUFE_ORDNER}vorfall-koerper.ts`;
const TORE_VOR_DEM_ANRUF = `${ANRUFE_ORDNER}outbound-gates.ts`;
const FRISTEN_LAUF = `${ANRUFE_ORDNER}fristen-lauf.ts`;
const AUSFALL_WAECHTER = `${ANRUFE_ORDNER}outage-report.ts`;
const PREISDRIFT_WACHE = "src/billing/price-drift-watch.ts";
const SERVER = "src/server.js";
const PFLICHT_AUSFALL = "server-baut-ausfall-meldung";
const TESTREGEL = "tests-nur-ueber-eingaenge";

test("Anrufe-Eingang: die 37 übrigen Anrufdateien liegen flach unter src/anrufe/, und am früheren Ort liegt auch keine Weiterleitung", () => {
  assert.equal(UEBRIGE_ANRUFDATEIEN.length, 37, "der Plan nennt 37 Dateien");
  const fehlen = UEBRIGE_ANRUFDATEIEN.map(({ jetzt }) => jetzt).filter((pfad) => !vorhanden(pfad));
  assert.deepEqual(fehlen, [], `diese Dateien fehlen noch unter ${ANRUFE_ORDNER}: ${fehlen.join(", ")}`);
  const frueher = UEBRIGE_ANRUFDATEIEN.map(({ frueher }) => frueher).filter(vorhanden);
  assert.deepEqual(frueher, [], `diese Dateien liegen noch am früheren Ort: ${frueher.join(", ")}`);
});

const ZUGBUDGET_FRUEHER = `${ANRUFE_ORDNER}turn-budget.ts`;
const ZUGBUDGET = "src/begriffe/turn-budget.ts";

test("Anrufe-Eingang: das Zugbudget liegt als reines Wissen bei den Begriffen, unter src/anrufe/ liegt keine Weiterleitung", () => {
  assert.equal(vorhanden(ZUGBUDGET_FRUEHER), false, `${ZUGBUDGET_FRUEHER} liegt noch am früheren Ort`);
  assert.ok(vorhanden(ZUGBUDGET), `${ZUGBUDGET} fehlt`);
  assert.equal(bausteinVon(ZUGBUDGET), "begriffe");
});

test("Anrufe-Eingang: src/anrufe/vorfall-koerper.ts ist die Datei selbst und leitet nicht mehr nach src/telephony/ weiter", () => {
  assert.ok(vorhanden(VORFALL_KOERPER), `${VORFALL_KOERPER} fehlt`);
  const weiter = importZiele([VORFALL_KOERPER])
    .filter(({ nach }) => nach.startsWith("src/telephony/") || nach.startsWith("src/elevenlabs/"))
    .map(({ von, nach }) => `${von} → ${nach}`);
  assert.deepEqual(weiter, [], `${VORFALL_KOERPER} baut den Vorfall selbst; gefunden: ${weiter.join(", ")}`);
});

test("Anrufe-Eingang: quellen von anrufe nennt nur noch src/anrufe/ und den Rest des Sprachagenten", () => {
  assert.deepEqual(
    anrufe.quellen.toSorted(),
    [ANRUFE_ORDNER, ...REST_DES_SPRACHAGENTEN].toSorted(),
    "alle übrigen Anrufdateien gehören über den Ordner src/anrufe/ zu anrufe",
  );
  const falsch = UEBRIGE_ANRUFDATEIEN.map(({ jetzt }) => jetzt).filter((pfad) => bausteinVon(pfad) !== ANRUFE);
  assert.deepEqual(falsch, [], `diese Dateien gehören nicht zu anrufe: ${falsch.join(", ")}`);
});

test("Anrufe-Eingang: importiert ein neuer Test src/anrufe/outbound-gates.ts direkt, ist die Architekturprüfung rot", () => {
  assert.ok(vorhanden(TORE_VOR_DEM_ANRUF), `${TORE_VOR_DEM_ANRUF} fehlt, dann prüft dieser Test nichts`);
  const { forbidden } = createRequire(import.meta.url)("../../.dependency-cruiser.cjs");
  const regel = forbidden.find(({ name }) => name === TESTREGEL);
  const erlaubt = regel.to.pathNot.map((muster) => new RegExp(muster));
  assert.deepEqual(
    erlaubt.filter((muster) => muster.test(TORE_VOR_DEM_ANRUF)).map(String),
    [],
    `${TESTREGEL} lässt ${TORE_VOR_DEM_ANRUF} durch; Tests prüfen die Tore über ${EINGANG} oder die Route`,
  );
});

test("Anrufe-Eingang: Date.now() oder eine modulweite Map in src/anrufe/fristen-lauf.ts meldet ESLint", async () => {
  assert.ok(vorhanden(FRISTEN_LAUF), `${FRISTEN_LAUF} fehlt, dann prüft dieser Test nichts`);
  const quelltext = "export const jetzt = () => Date.now();\nconst offen = new Map();\nexport const merke = (schluessel) => offen.set(schluessel, 1);\n";
  const [ergebnis] = await new ESLint({ cwd: WURZEL }).lintText(quelltext, { filePath: join(WURZEL, FRISTEN_LAUF) });
  const { messages } = ergebnis;
  assert.ok(
    messages.some(({ ruleId, message }) => ruleId === "no-restricted-properties" && /Uhr als Wert übergeben/.test(message)),
    `Date.now() in ${FRISTEN_LAUF} meldet ESLint; gemeldet: ${JSON.stringify(messages)}`,
  );
  assert.ok(
    messages.some(({ ruleId }) => ruleId === REGEL_MODULWEITE_SAMMLUNG),
    `new Map() auf Modulebene in ${FRISTEN_LAUF} meldet ESLint; gemeldet: ${JSON.stringify(messages)}`,
  );
});

function pflichtBefunde(serverQuelltext) {
  const ordner = mkdtempSync(join(tmpdir(), "anrufe-pflicht-"));
  try {
    for (const [pfad, inhalt] of [
      [SERVER, serverQuelltext],
      [AUSFALL_WAECHTER, "export const waechter = 1;\n"],
      [PREISDRIFT_WACHE, "export const wache = 1;\n"],
    ]) {
      mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
      writeFileSync(join(ordner, pfad), inhalt);
    }
    const lauf = spawnSync(
      join(WURZEL, "node_modules/.bin/depcruise"),
      ["src", "--config", join(WURZEL, ".dependency-cruiser.cjs"), "--output-type", "json"],
      { cwd: ordner, encoding: "utf8", maxBuffer: GROSSE_AUSGABE, timeout: KIND_FRIST_MS },
    );
    const { violations } = JSON.parse(lauf.stdout).summary;
    return violations.map(({ rule }) => rule.name).filter((name) => name.startsWith("server-baut-"));
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

test("Anrufe-Eingang: importiert src/server.js den Ausfallwächter src/anrufe/outage-report.ts, ist die Pflichtregel erfüllt", () => {
  const befund = pflichtBefunde('import "./anrufe/outage-report.ts";\nimport "./billing/price-drift-watch.ts";\n');
  assert.deepEqual(befund, [], `die Pflichtregel zeigt auf ${AUSFALL_WAECHTER}, nicht ins Leere`);
});

test("Anrufe-Eingang: fehlt in src/server.js der Import des Ausfallwächters, ist die Architekturprüfung rot", () => {
  const befund = pflichtBefunde('import "./billing/price-drift-watch.ts";\n');
  assert.deepEqual(befund, [PFLICHT_AUSFALL], `ohne den Import von ${AUSFALL_WAECHTER} fehlt der Wächter im laufenden Dienst`);
});
