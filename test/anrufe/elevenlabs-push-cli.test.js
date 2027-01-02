import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { before, describe, it, test } from "node:test";
import { fileURLToPath } from "node:url";

import { SCHLUESSELBUND_HINWEIS } from "../../scripts/lib/schluesselbund.mjs";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { ELEVENLABS_PUSH_SCHLUESSEL as SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { agentKonfig } from "../helpers/el-vorlage-variablen.mjs";
import { starteAttrappe } from "./attrappen-server.js";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const SKRIPT = join(WURZEL, "scripts", "push-elevenlabs.mjs");
const ZUORDNUNG = join(WURZEL, "elevenlabs", "agents.json");
const REPO_DATEIEN = [ZUORDNUNG, join(WURZEL, "elevenlabs", "agent_configs", "staging.json"), join(WURZEL, "elevenlabs", "agent_configs", "produktion.json")];
const STAGING_ID = "agent_8701m438gxj4fxb8htht7e6fa7eb";
const PRODUKTION_ID = "agent_5301kwkh9vv3ezesf100pggfj9rs";
const AGENT_PFAD = "/v1/convai/agents/";
const GRENZE = { timeout: 120_000 };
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

async function elevenLabsAttrappe({ patchStatus = HTTP_OK, rueckleseOhneSpeed = false } = {}) {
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
  return { url: attrappe.url, anfragen, close: attrappe.close };
}

function starteSkript({ agentId, schluessel, basis, argumente, temp }) {
  const umgebung = kindUmgebung({
    TMPDIR: temp,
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

const dateistand = () =>
  REPO_DATEIEN.map((datei) => ({ datei, inhalt: readFileSync(datei, "utf8"), geaendertUm: String(statSync(datei, { bigint: true }).mtimeNs) }));

async function uebertrage({ agentId = STAGING_ID, schluessel = SCHLUESSEL, argumente = [], ...anbieter } = {}) {
  const attrappe = await elevenLabsAttrappe(anbieter);
  const temp = mkdtempSync(join(tmpdir(), "push-cli-tmpdir-"));
  const vorher = dateistand();
  try {
    const { code, ausgabe } = await starteSkript({ agentId, schluessel, basis: attrappe.url, argumente, temp });
    return { code, ausgabe, anfragen: attrappe.anfragen, vorher, nachher: dateistand(), uebrigImTemp: readdirSync(temp) };
  } finally {
    rmSync(temp, { recursive: true, force: true });
    await attrappe.close();
  }
}

const patchesVon = (anfragen) => anfragen.filter(({ methode }) => methode === "PATCH");
const anweisungVon = (konfiguration) => konfiguration.agent.prompt;
const werkzeugeVon = (konfiguration) => anweisungVon(konfiguration).built_in_tools;

const AGENTEN = [
  {
    name: "Hermes Staging",
    agentId: STAGING_ID,
    fremd: PRODUKTION_ID,
    datei: "staging.json",
    werkzeuge: ["tool_8301maw7az5rfzhrntv6s45vaw79", "tool_5401maw7azgcffctya6mg6gdwcrm"],
    aufbewahrung: "bleiben die Gespräche für unsere Tests bei ElevenLabs nachlesbar",
    privacy: { retention_days: -1, delete_transcript_and_pii: false, delete_audio: false, record_voice: false, apply_to_existing_conversations: false },
  },
  {
    name: "Hermes",
    agentId: PRODUKTION_ID,
    fremd: STAGING_ID,
    datei: "produktion.json",
    werkzeuge: ["tool_8801m00mvv3zfxhbcwbszpvfg9ae", "tool_6601m0bpfeqme9ssbpw9z8qhreyy"],
    aufbewahrung: "löscht ElevenLabs die Gespräche, spätestens nach einem Tag",
    privacy: { retention_days: 1, delete_transcript_and_pii: true, delete_audio: true, record_voice: false, apply_to_existing_conversations: false },
  },
];

const laeufe = new Map();

before(async () => {
  for (const { agentId } of AGENTEN) laeufe.set(agentId, await uebertrage({ agentId }));
}, GRENZE);

function uebertragenerAgent(agentId) {
  const [patch] = patchesVon(laeufe.get(agentId).anfragen);
  return patch.koerper;
}

for (const { name, agentId, fremd, datei, werkzeuge, aufbewahrung, privacy } of AGENTEN)
  describe(`elevenlabs:push für den Agenten „${name}“`, () => {
    it("überträgt genau einmal, nur an diesen Agenten, und endet mit Erfolg", () => {
      const lauf = laeufe.get(agentId);
      assert.equal(lauf.code, 0, lauf.ausgabe);
      assert.deepEqual(
        patchesVon(lauf.anfragen).map(({ pfad, schluessel, koerper }) => ({ pfad, schluessel, name: koerper.name })),
        [{ pfad: `${AGENT_PFAD}${agentId}`, schluessel: SCHLUESSEL, name }],
      );
      assert.deepEqual(lauf.anfragen.filter(({ pfad }) => pfad === `${AGENT_PFAD}${fremd}`), [], "keine Anfrage an den anderen Agenten");
      assert.equal(lauf.ausgabe.includes(SCHLUESSEL), false, "die Ausgabe nennt den Schlüssel nicht");
    });

    it("lässt die Dateien im Repo unberührt und räumt seinen Arbeitsordner weg", () => {
      const lauf = laeufe.get(agentId);
      assert.deepEqual(lauf.nachher, lauf.vorher);
      assert.deepEqual(lauf.uebrigImTemp, []);
    });

    it("nennt jedes eingebaute Werkzeug so, dass ElevenLabs die Übertragung annimmt, und lässt auf der Mailbox den Text des Servers sprechen", () => {
      const eingebaut = werkzeugeVon(uebertragenerAgent(agentId).conversation_config);
      assert.deepEqual(Object.fromEntries(Object.entries(eingebaut).map(([schluessel, werkzeug]) => [schluessel, werkzeug?.params?.system_tool_type])), {
        end_call: "end_call",
        language_detection: "language_detection",
        play_keypad_touch_tone: "play_keypad_touch_tone",
        voicemail_detection: "voicemail_detection",
        skip_turn: "skip_turn",
      });
      assert.equal(eingebaut.voicemail_detection.params.voicemail_message, "{{voicemail_line}}");
    });

    it("hängt genau die Werkzeuge dieser Umgebung an den Agenten", () => {
      assert.deepEqual(anweisungVon(uebertragenerAgent(agentId).conversation_config).tool_ids, werkzeuge);
    });

    it("lässt den Agenten nach 5 Sekunden Stille nachfragen und erst nach 300 Sekunden Stille auflegen, damit er Warteschleifen aushält", () => {
      const { turn_timeout: nachfrageS, silence_end_call_timeout: auflegenS } = uebertragenerAgent(agentId).conversation_config.turn;
      assert.deepEqual({ nachfrageS, auflegenS }, { nachfrageS: 5, auflegenS: 300 });
    });

    it("überträgt die Anweisungen aus der Datei dieses Agenten, spricht mit Betonung und schweigt nach einem Tastendruck", () => {
      const konfiguration = uebertragenerAgent(agentId).conversation_config;
      assert.equal(anweisungVon(konfiguration).prompt, anweisungVon(agentKonfig(datei)).prompt);
      assert.equal(konfiguration.tts.expressive_mode, true, "Angaben wie [warmly] sind Betonung, kein gesprochener Text");
      assert.equal(werkzeugeVon(konfiguration).play_keypad_touch_tone.params.suppress_turn_after_dtmf, true, "der Agent spricht nicht in das Menü hinein");
    });

    it(`Datenschutz: Danach ${aufbewahrung}, und ElevenLabs wertet ihre Themen nicht aus`, () => {
      const { privacy: uebertragen, topic_discovery: themen } = uebertragenerAgent(agentId).platform_settings;
      assert.deepEqual(Object.fromEntries(Object.keys(privacy).map((feld) => [feld, uebertragen[feld]])), privacy);
      assert.deepEqual(themen, { enabled: false });
    });

    it("lässt ElevenLabs Gespräche mit diesem Agenten nur mit Anmeldung zu, damit niemand mit der bloßen Agenten-ID auf unsere Kosten spricht", () => {
      assert.deepEqual(uebertragenerAgent(agentId).platform_settings.auth, { enable_auth: true });
    });
  });

test("elevenlabs:push für „Hermes Staging“ lässt ElevenLabs Zahlen und Uhrzeiten aussprechen und füllt 2 Sekunden Stille mit dem festen „Hmm...“ statt mit einem erfundenen Satz", () => {
  const { tts, turn } = uebertragenerAgent(STAGING_ID).conversation_config;
  const { timeout_seconds, message, use_llm_generated_message, llm_generated_message_prompt_override } = turn.soft_timeout_config;
  assert.equal(tts.text_normalisation_type, "elevenlabs");
  assert.deepEqual(
    { timeout_seconds, message, use_llm_generated_message, llm_generated_message_prompt_override },
    { timeout_seconds: 2, message: "Hmm...", use_llm_generated_message: false, llm_generated_message_prompt_override: undefined },
  );
});

test("elevenlabs:push hat keinen Probelauf: Auch mit --pruefen überträgt er genau einmal", GRENZE, async () => {
  const lauf = await uebertrage({ argumente: ["--pruefen"] });
  assert.equal(lauf.code, 0, lauf.ausgabe);
  assert.equal(patchesVon(lauf.anfragen).length, 1);
});

test("Lehnt ElevenLabs die Übertragung mit HTTP 500 ab, scheitert elevenlabs:push, lässt die Dateien im Repo unberührt und räumt auf", GRENZE, async () => {
  const lauf = await uebertrage({ patchStatus: HTTP_FEHLER });
  assert.equal(patchesVon(lauf.anfragen).length, 1, "die Übertragung wurde versucht");
  assert.notEqual(lauf.code, 0, lauf.ausgabe);
  assert.deepEqual(lauf.nachher, lauf.vorher);
  assert.deepEqual(lauf.uebrigImTemp, []);
  assert.equal(lauf.ausgabe.includes(SCHLUESSEL), false, "die Ausgabe nennt den Schlüssel nicht");
});

test("Übernimmt ElevenLabs ein übertragenes Feld nicht, nennt elevenlabs:push es, bricht den Deploy aber nicht ab", GRENZE, async () => {
  const lauf = await uebertrage({ rueckleseOhneSpeed: true });
  const [{ koerper }] = patchesVon(lauf.anfragen);
  assert.equal(koerper.conversation_config.tts.speed, 1.2, "das Feld wurde übertragen");
  assert.equal(lauf.code, 0, lauf.ausgabe);
  assert.ok(lauf.ausgabe.includes("conversation_config.tts.speed"), lauf.ausgabe);
});

for (const { fall, meldung, ...eingabe } of [
  { fall: "der Schlüssel", schluessel: "", meldung: SCHLUESSELBUND_HINWEIS },
  { fall: "die ID des Agenten", agentId: "", meldung: "ELEVENLABS_AGENT_ID" },
  { fall: "der Agent mit dieser ID in elevenlabs/agents.json", agentId: "agent_unbekannt", meldung: "ELEVENLABS_AGENT_ID" },
])
  test(`Fehlt ${fall}, überträgt elevenlabs:push nichts und sagt, was fehlt`, GRENZE, async () => {
    const lauf = await uebertrage(eingabe);
    assert.notEqual(lauf.code, 0, lauf.ausgabe);
    assert.deepEqual(lauf.anfragen, []);
    assert.ok(lauf.ausgabe.includes(meldung), lauf.ausgabe);
    assert.equal(lauf.ausgabe.includes(SCHLUESSEL), false, "die Ausgabe nennt den Schlüssel nicht");
  });
