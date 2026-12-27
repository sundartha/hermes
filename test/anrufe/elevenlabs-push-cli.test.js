import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { SCHLUESSELBUND_HINWEIS } from "../../scripts/lib/schluesselbund.mjs";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { ELEVENLABS_PUSH_SCHLUESSEL as SCHLUESSEL, ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteErsatz } from "../last/ersatz-starten.js";
import { agentKonfig } from "../helpers/el-vorlage-variablen.mjs";
import { starteAttrappe } from "./attrappen-server.js";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const SKRIPT = join(WURZEL, "scripts", "push-elevenlabs.mjs");
const ZUORDNUNG = join(WURZEL, "elevenlabs", "agents.json");
const PAKET = join(WURZEL, "package.json");
const REPO_DATEIEN = [ZUORDNUNG, join(WURZEL, "elevenlabs", "agent_configs", "staging.json"), join(WURZEL, "elevenlabs", "agent_configs", "produktion.json")];
const STAGING_ID = "agent_8701m438gxj4fxb8htht7e6fa7eb";
const PRODUKTION_ID = "agent_5301kwkh9vv3ezesf100pggfj9rs";
const AGENT_PFAD = "/v1/convai/agents/";
const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_FEHLER = 500;
const SICHERHEITSWERKZEUG_FEHLT = 44;

function sicherheitsAttrappe() {
  const verzeichnis = mkdtempSync(join(tmpdir(), "push-cli-security-"));
  const datei = join(verzeichnis, "security");
  writeFileSync(datei, `#!/bin/sh\nexit ${SICHERHEITSWERKZEUG_FEHLT}\n`);
  chmodSync(datei, 0o755);
  return verzeichnis;
}

const SICHERHEIT = sicherheitsAttrappe();

function lesKoerper(anfrage) {
  return new Promise((fertig) => {
    let text = "";
    anfrage.setEncoding("utf8");
    anfrage.on("data", (teil) => (text += teil));
    anfrage.on("end", () => fertig(text));
  });
}

function ohneSpeed(koerper) {
  const kopie = structuredClone(koerper);
  delete kopie?.conversation_config?.tts?.speed;
  return kopie;
}

async function elevenLabsAttrappe(t, { patchStatus = HTTP_OK, rueckleseOhneSpeed = false } = {}) {
  const anfragen = [];
  const stand = new Map();
  const attrappe = await starteAttrappe(async (anfrage, antwort) => {
    const roh = await lesKoerper(anfrage);
    const pfad = anfrage.url.split("?")[0];
    const agentId = pfad.startsWith(AGENT_PFAD) ? pfad.slice(AGENT_PFAD.length) : "";
    const koerper = roh ? JSON.parse(roh) : undefined;
    anfragen.push({ methode: anfrage.method, pfad, schluessel: anfrage.headers["xi-api-key"], koerper });
    const status = anfrage.method === "PATCH" ? patchStatus : HTTP_OK;
    if (anfrage.method === "PATCH" && status === HTTP_OK) stand.set(agentId, { ...koerper, agent_id: agentId });
    const gespeichert = stand.get(agentId) ?? { agent_id: agentId, name: "", conversation_config: {} };
    const rueckgabe = rueckleseOhneSpeed && anfrage.method === "GET" ? ohneSpeed(gespeichert) : gespeichert;
    antwort.writeHead(status, { "content-type": "application/json" });
    antwort.end(JSON.stringify(status === HTTP_OK ? rueckgabe : { detail: "Attrappe: Fehler" }));
  });
  t.after(() => attrappe.close());
  return { url: attrappe.url, anfragen };
}

function push({ agentId, schluessel, basis, argumente = [], temp }) {
  const umgebung = kindUmgebung({
    ...(temp ? { TMPDIR: temp } : {}),
    NODE_ENV: "test",
    PATH: `${SICHERHEIT}${delimiter}${process.env.PATH}`,
    ELEVENLABS_AGENT_ID: agentId,
    ELEVENLABS_API_KEY: schluessel,
    ELEVENLABS_API_BASE: basis,
  });
  const kind = spawn(process.execPath, [SKRIPT, ...argumente], { cwd: WURZEL, env: umgebung, stdio: ["ignore", "pipe", "pipe"] });
  let ausgabe = "";
  for (const strom of [kind.stdout, kind.stderr]) strom.on("data", (teil) => (ausgabe += teil));
  return new Promise((fertig) => kind.on("close", (code, signal) => fertig({ code, signal, ausgabe })));
}

const anAgent = (anfragen, agentId) => anfragen.filter((anfrage) => anfrage.pfad === `${AGENT_PFAD}${agentId}`);

const UEBERTRAGUNGEN = [
  { agentId: STAGING_ID, name: "Hermes Staging", fremd: PRODUKTION_ID, datei: "staging.json" },
  { agentId: PRODUKTION_ID, name: "Hermes", fremd: STAGING_ID, datei: "produktion.json" },
];

const promptDerDatei = (datei) => agentKonfig(datei).agent.prompt.prompt;

for (const { agentId, name, fremd } of UEBERTRAGUNGEN) {
  test(`elevenlabs:push mit ELEVENLABS_AGENT_ID=${agentId} sendet genau ein PATCH an diesen Agenten mit name "${name}" und dem Schluessel, nichts an ${fremd}, und endet mit Exit 0`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const zuordnungVorher = readFileSync(ZUORDNUNG, "utf8");
    const attrappe = await elevenLabsAttrappe(t);
    const lauf = await push({ agentId, schluessel: SCHLUESSEL, basis: attrappe.url });
    assert.equal(lauf.code, 0, `Exit 0 erwartet, Ausgabe:\n${lauf.ausgabe}`);
    const patches = attrappe.anfragen.filter((anfrage) => anfrage.methode === "PATCH");
    assert.equal(patches.length, 1, `genau ein PATCH erwartet, bekam ${JSON.stringify(attrappe.anfragen.map(({ methode, pfad }) => `${methode} ${pfad}`))}`);
    assert.equal(patches[0].pfad, `${AGENT_PFAD}${agentId}`, "das PATCH geht an den Agenten aus ELEVENLABS_AGENT_ID");
    assert.equal(patches[0].koerper?.name, name, "das PATCH traegt den Namen aus der Datei dieses Agenten");
    assert.equal(patches[0].schluessel, SCHLUESSEL, "das PATCH traegt den gesetzten Schluessel im Kopf xi-api-key");
    assert.deepEqual(anAgent(attrappe.anfragen, fremd), [], `keine Anfrage an den anderen Agenten ${fremd}`);
    assert.equal(lauf.ausgabe.includes(SCHLUESSEL), false, "die Ausgabe nennt den Schluesselwert nicht");
    assert.equal(readFileSync(ZUORDNUNG, "utf8"), zuordnungVorher, "elevenlabs/agents.json bleibt nach der Uebertragung byte-gleich");
  });
}

const EINGEBAUTE_WERKZEUGE = ["end_call", "language_detection", "play_keypad_touch_tone", "voicemail_detection", "skip_turn"];
const STILLE_ENDE_S = 300;
const WARTESCHLEIFE = [
  { agentId: STAGING_ID, name: "Hermes Staging" },
  { agentId: PRODUKTION_ID, name: "Hermes" },
];
const TURN_TIMEOUT_S = 5;
const werkzeugeVon = (konfiguration) => konfiguration?.agent?.prompt?.built_in_tools ?? {};
const promptVon = (konfiguration) => konfiguration?.agent?.prompt?.prompt ?? "";
const saetzeMit = (text, wort) => text.split(/(?<=[.!?])\s+/).filter((satz) => satz.includes(wort));


async function patchKoerper(t, agentId) {
  const attrappe = await elevenLabsAttrappe(t);
  const lauf = await push({ agentId, schluessel: SCHLUESSEL, basis: attrappe.url });
  const patch = attrappe.anfragen.find((anfrage) => anfrage.methode === "PATCH");
  assert.ok(patch, `ein PATCH erwartet, Ausgabe:\n${lauf.ausgabe}`);
  return patch.koerper;
}

const agentAusPatch = async (t, agentId) => (await patchKoerper(t, agentId))?.conversation_config;

for (const { agentId, name } of WARTESCHLEIFE) {
  test(`elevenlabs:push fuer "${name}" nennt ElevenLabs bei jedem eingebauten Werkzeug params.system_tool_type, sonst lehnt ElevenLabs die Uebertragung mit HTTP 400 ab, und behaelt den Mailbox-Text`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const werkzeuge = werkzeugeVon(await agentAusPatch(t, agentId));
    assert.equal(werkzeuge.voicemail_detection?.params?.voicemail_message, "{{voicemail_line}}", "auf der Mailbox spricht der Agent weiter den Text, den der Server je Anruf setzt");
    const typen = Object.fromEntries(Object.entries(werkzeuge).map(([schluessel, werkzeug]) => [schluessel, werkzeug?.params?.system_tool_type]));
    const erwartet = Object.fromEntries(EINGEBAUTE_WERKZEUGE.map((werkzeug) => [werkzeug, werkzeug]));
    assert.deepEqual(typen, erwartet, `"${name}" traegt genau diese eingebauten Werkzeuge, params.system_tool_type ist bei jedem gleich seinem Schluessel`);
  });
}

for (const { agentId, name } of WARTESCHLEIFE) {
  test(`elevenlabs:push fuer "${name}": Stille beendet den Anruf nach ${STILLE_ENDE_S} s, turn_timeout bleibt ${TURN_TIMEOUT_S} s (Issue 8787)`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const konfiguration = await agentAusPatch(t, agentId);
    assert.equal(konfiguration?.turn?.silence_end_call_timeout, STILLE_ENDE_S, `"${name}": nach so vielen Sekunden Stille legt der Agent auf`);
    assert.equal(konfiguration?.turn?.turn_timeout, TURN_TIMEOUT_S, `"${name}": turn_timeout bleibt ${TURN_TIMEOUT_S} s`);
  });
}

const SCHWEIGEN_IN_DER_WARTESCHLEIFE = [
  { agentId: STAGING_ID, name: "Hermes Staging", anlass: "Wartemusik", woerter: [/hold music/i] },
  { agentId: PRODUKTION_ID, name: "Hermes", anlass: "Wartemusik und Warteansage", woerter: [/hold music/i, /announcement/i] },
];

for (const { agentId, name, anlass, woerter } of SCHWEIGEN_IN_DER_WARTESCHLEIFE) {
  test(`elevenlabs:push fuer "${name}": der Agent darf in der Warteschleife per skip_turn schweigen, und der Prompt sagt es fuer ${anlass} (Issue 8787)`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const konfiguration = await agentAusPatch(t, agentId);
    assert.equal(werkzeugeVon(konfiguration).skip_turn?.params?.system_tool_type, "skip_turn", `skip_turn ist bei "${name}" eingeschaltet`);
    const saetze = saetzeMit(promptVon(konfiguration), "skip_turn");
    for (const wort of woerter)
      assert.ok(saetze.some((satz) => wort.test(satz)), `der Prompt sagt bei ${wort} nicht, dass der Agent skip_turn ruft, Saetze mit skip_turn: ${JSON.stringify(saetze)}`);
  });
}

const EIGENE_WERKZEUGE = [
  { agentId: STAGING_ID, name: "Hermes Staging", toolIds: ["tool_8301maw7az5rfzhrntv6s45vaw79", "tool_5401maw7azgcffctya6mg6gdwcrm"] },
  { agentId: PRODUKTION_ID, name: "Hermes", toolIds: ["tool_8801m00mvv3zfxhbcwbszpvfg9ae", "tool_6601m0bpfeqme9ssbpw9z8qhreyy"] },
];

for (const { agentId, name, toolIds } of EIGENE_WERKZEUGE) {
  test(`elevenlabs:push fuer "${name}" haengt genau die Werkzeuge dieser Umgebung an den Agenten`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const konfiguration = await agentAusPatch(t, agentId);
    assert.deepEqual(konfiguration?.agent?.prompt?.tool_ids, toolIds);
  });
}

test('elevenlabs:push fuer "Hermes Staging": ElevenLabs spricht Zahlen und Uhrzeiten selbst aus, und nach 2 s Stille kommt das feste "Hmm..." statt eines erfundenen Satzes', { timeout: ZEITGRENZE_MS }, async (t) => {
  const { tts, turn } = await agentAusPatch(t, STAGING_ID);
  const stille = turn.soft_timeout_config;
  assert.deepEqual(
    {
      text_normalisation_type: tts.text_normalisation_type,
      use_llm_generated_message: stille.use_llm_generated_message,
      llm_generated_message_prompt_override: stille.llm_generated_message_prompt_override,
      message: stille.message,
      timeout_seconds: stille.timeout_seconds,
    },
    {
      text_normalisation_type: "elevenlabs",
      use_llm_generated_message: false,
      llm_generated_message_prompt_override: undefined,
      message: "Hmm...",
      timeout_seconds: 2,
    },
  );
});

for (const { agentId, name, datei } of UEBERTRAGUNGEN) {
  test(`elevenlabs:push fuer "${name}" uebertraegt den Prompt aus ${datei}, spricht mit Betonungsangaben und schweigt nach einem Tastendruck`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const konfiguration = await agentAusPatch(t, agentId);
    assert.equal(promptVon(konfiguration), promptDerDatei(datei), `das PATCH an "${name}" traegt genau den Prompt aus ${datei}`);
    assert.equal(konfiguration?.tts?.expressive_mode, true, `"${name}" spricht Angaben wie [warmly] als Betonung, nicht als Text`);
    assert.equal(
      werkzeugeVon(konfiguration).play_keypad_touch_tone?.params?.suppress_turn_after_dtmf,
      true,
      `"${name}" spricht nach einem Tastendruck nicht in das Menue hinein`,
    );
  });
}

const DATENSCHUTZ = [
  {
    agentId: STAGING_ID,
    name: "Hermes Staging",
    verhalten: "die Gespraeche bleiben fuer unsere Tests bei ElevenLabs nachlesbar",
    privacy: { retention_days: -1, delete_transcript_and_pii: false, delete_audio: false, record_voice: false, apply_to_existing_conversations: false },
  },
  {
    agentId: PRODUKTION_ID,
    name: "Hermes",
    verhalten: "nach dem Kostenlauf wird das Gespraech bei ElevenLabs geloescht, spaetestens die Aufbewahrung von einem Tag raeumt es weg",
    privacy: { retention_days: 1, delete_transcript_and_pii: true, delete_audio: true, record_voice: false, apply_to_existing_conversations: false },
  },
];

for (const { agentId, name, verhalten, privacy } of DATENSCHUTZ) {
  test(`elevenlabs:push fuer "${name}": ${verhalten}, und ElevenLabs wertet ihre Themen nicht aus (Issue 8556)`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const einstellungen = (await patchKoerper(t, agentId))?.platform_settings;
    const gesendet = Object.fromEntries(Object.keys(privacy).map((feld) => [feld, einstellungen?.privacy?.[feld]]));
    assert.deepEqual(gesendet, privacy, `"${name}": ${verhalten}`);
    assert.deepEqual(einstellungen?.topic_discovery, { enabled: false }, `das PATCH an "${name}" schaltet die Themenauswertung (platform_settings.topic_discovery) aus`);
  });
}

test("elevenlabs:push wertet Argumente auf der Befehlszeile nicht aus: mit --pruefen uebertraegt er trotzdem genau einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await elevenLabsAttrappe(t);
  const lauf = await push({ agentId: STAGING_ID, schluessel: SCHLUESSEL, basis: attrappe.url, argumente: ["--pruefen"] });
  assert.equal(lauf.code, 0, `Exit 0 erwartet, Ausgabe:\n${lauf.ausgabe}`);
  assert.equal(anAgent(attrappe.anfragen, STAGING_ID).filter((anfrage) => anfrage.methode === "PATCH").length, 1, "genau ein PATCH an den Staging-Agenten");
});

const ABBRUECHE = [
  { fall: "ohne Schluessel und ohne ID", agentId: "", schluessel: "", meldung: SCHLUESSELBUND_HINWEIS },
  { fall: "ohne Schluessel mit unbekannter ID", agentId: "agent_x", schluessel: "", meldung: SCHLUESSELBUND_HINWEIS },
  { fall: "ohne Schluessel mit der Staging-ID", agentId: STAGING_ID, schluessel: "", meldung: SCHLUESSELBUND_HINWEIS },
  { fall: "mit Schluessel ohne ID", agentId: "", schluessel: SCHLUESSEL, meldung: "ELEVENLABS_AGENT_ID" },
  { fall: "mit Schluessel und einer ID, die nicht in elevenlabs/agents.json steht", agentId: "agent_unbekannt", schluessel: SCHLUESSEL, meldung: "ELEVENLABS_AGENT_ID" },
];

for (const { fall, agentId, schluessel, meldung } of ABBRUECHE) {
  test(`elevenlabs:push ${fall}: Exit ungleich 0, keine Anfrage, die Ausgabe nennt ${meldung === SCHLUESSELBUND_HINWEIS ? "den Schluessel-Hinweis" : meldung} und nie den Schluessel`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const attrappe = await elevenLabsAttrappe(t);
    const lauf = await push({ agentId, schluessel, basis: attrappe.url });
    assert.notEqual(lauf.code, 0, `Exit ungleich 0 erwartet, Ausgabe:\n${lauf.ausgabe}`);
    assert.deepEqual(attrappe.anfragen, [], "die Attrappe empfaengt keine Anfrage");
    assert.ok(lauf.ausgabe.includes(meldung), `die Ausgabe nennt ${JSON.stringify(meldung)}, bekam:\n${lauf.ausgabe}`);
    assert.equal(lauf.ausgabe.includes(SCHLUESSEL), false, "die Ausgabe nennt den Schluesselwert nicht");
  });
}

test("elevenlabs:push endet mit Exit ungleich 0, wenn ElevenLabs das PATCH mit HTTP 500 beantwortet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await elevenLabsAttrappe(t, { patchStatus: HTTP_FEHLER });
  const lauf = await push({ agentId: STAGING_ID, schluessel: SCHLUESSEL, basis: attrappe.url });
  assert.equal(attrappe.anfragen.filter((anfrage) => anfrage.methode === "PATCH").length, 1, "das PATCH wurde gesendet");
  assert.notEqual(lauf.code, 0, `Exit ungleich 0 erwartet, Ausgabe:\n${lauf.ausgabe}`);
  assert.equal(lauf.ausgabe.includes(SCHLUESSEL), false, "die Ausgabe nennt den Schluesselwert nicht");
});

test("elevenlabs:push endet mit Exit 0 und nennt conversation_config.tts.speed, wenn ElevenLabs das PATCH annimmt, das Feld beim Ruecklesen aber fehlt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await elevenLabsAttrappe(t, { rueckleseOhneSpeed: true });
  const lauf = await push({ agentId: STAGING_ID, schluessel: SCHLUESSEL, basis: attrappe.url });
  const patch = attrappe.anfragen.find((anfrage) => anfrage.methode === "PATCH");
  const tts = patch?.koerper?.conversation_config?.tts;
  assert.equal(tts?.speed, 1.2, "das PATCH traegt speed aus der Staging-Datei");
  assert.ok(attrappe.anfragen.some((anfrage) => anfrage.methode === "GET" && anfrage.pfad === `${AGENT_PFAD}${STAGING_ID}`), "nach dem PATCH wird der Agent zurueckgelesen");
  assert.equal(lauf.code, 0, `Exit 0 erwartet, ein fehlendes Feld bricht den Deploy nicht ab, Ausgabe:\n${lauf.ausgabe}`);
  assert.ok(lauf.ausgabe.includes("conversation_config.tts.speed"), `die Ausgabe nennt das nicht uebernommene Feld, bekam:\n${lauf.ausgabe}`);
  assert.equal(lauf.ausgabe.includes(SCHLUESSEL), false, "die Ausgabe nennt den Schluesselwert nicht");
});

function stempel() {
  return REPO_DATEIEN.map((datei) => ({ datei, inhalt: readFileSync(datei, "utf8"), mtimeNs: statSync(datei, { bigint: true }).mtimeNs }));
}

function leererTempOrdner(t) {
  const ordner = mkdtempSync(join(tmpdir(), "push-cli-tmpdir-"));
  t.after(() => rmSync(ordner, { recursive: true, force: true }));
  return ordner;
}

const REPO_UNBERUEHRT = [
  { fall: "nach einer Uebertragung mit Exit 0", patchStatus: HTTP_OK, exitNull: true },
  { fall: "nach einer Uebertragung, die ElevenLabs mit HTTP 500 ablehnt", patchStatus: HTTP_FEHLER, exitNull: false },
];

for (const { fall, patchStatus, exitNull } of REPO_UNBERUEHRT) {
  test(`elevenlabs:push schreibt nicht in den Repo-Ordner ${fall}: agents.json und beide Agent-Dateien behalten Inhalt und Aenderungszeit, der Temp-Ordner ist danach leer`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const temp = leererTempOrdner(t);
    const vorher = stempel();
    const attrappe = await elevenLabsAttrappe(t, { patchStatus });
    const lauf = await push({ agentId: STAGING_ID, schluessel: SCHLUESSEL, basis: attrappe.url, temp });
    assert.equal(attrappe.anfragen.filter((anfrage) => anfrage.methode === "PATCH").length, 1, `das PATCH wurde gesendet, Ausgabe:\n${lauf.ausgabe}`);
    assert.equal(lauf.code === 0, exitNull, `Exit ${exitNull ? "0" : "ungleich 0"} erwartet, bekam ${lauf.code}, Ausgabe:\n${lauf.ausgabe}`);
    for (const [index, nachher] of stempel().entries()) {
      assert.equal(nachher.inhalt, vorher[index].inhalt, `${nachher.datei} hat nach dem Push denselben Inhalt`);
      assert.equal(nachher.mtimeNs, vorher[index].mtimeNs, `${nachher.datei} wurde beim Push nicht neu geschrieben (Aenderungszeit unveraendert)`);
    }
    assert.deepEqual(readdirSync(temp), [], "der Push raeumt seinen Arbeitsordner im TMPDIR wieder weg");
  });
}

test("package.json fuehrt @elevenlabs/cli fest in Version 1.18.0 unter dependencies, und elevenlabs:push startet scripts/push-elevenlabs.mjs", () => {
  const paket = JSON.parse(readFileSync(PAKET, "utf8"));
  assert.equal(paket.dependencies?.["@elevenlabs/cli"], "1.18.0", "das CLI steht mit fester Version unter dependencies, weil Render ohne Entwicklungspakete installieren kann");
  assert.equal(paket.devDependencies?.["@elevenlabs/cli"], undefined, "das CLI steht nicht unter devDependencies");
  assert.equal(paket.scripts?.["elevenlabs:push"], "node scripts/push-elevenlabs.mjs", "elevenlabs:push ruft den Aufruf ohne Schalter wie --ausfuehren auf");
});

test("elevenlabs:push gegen den Ersatz-Server endet mit Exit 0, und der Ersatz kennt den Weg", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const lauf = await push({ agentId: STAGING_ID, schluessel: ERSATZ_ZUGANG_TESTWERT, basis: ersatz.url });
  assert.equal(lauf.code, 0, `Exit 0 gegen den Ersatz-Server erwartet, Ausgabe:\n${lauf.ausgabe}`);
  assert.deepEqual((await ersatz.status()).unbekanntePfade, [], "der Push nutzt nur Wege, die der Ersatz umsetzt");
});
