import assert from "node:assert/strict";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { pathToFileURL } from "node:url";

import { checkElevenlabsTests } from "../../scripts/check-elevenlabs-tests.js";
import { say } from "../../src/telephony/directives.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import {
  AUSTAUSCH_DATEI_VARIABLE,
  PROMPT_AUSTAUSCH_VARIABLE,
  TTS_AUSTAUSCH_VARIABLE,
  mitAusgetauschtemTts,
} from "../gemeinsam/vorlage-tts-austausch.mjs";
import { ROOT } from "../helpers.js";
import {
  joined,
  makeRoot,
  removeRoots,
  writeJson,
  writeRegisteredDefinition,
} from "../helpers/elevenlabs-gate-fixture.mjs";
import { runPlayTtsProbe } from "../helpers/play-tts-stimm-probe.mjs";
import { starteHermesAufPglite } from "../pg-helpers.js";

const HTTP_OK = 200;
const TMP_PREFIX = "elevenlabs-tts-modell-";
const PROJEKT = "elevenlabs";
const VORLAGE = `${PROJEKT}/agent_configs/staging.json`;
const AUSTAUSCH_HOOK = pathToFileURL(join(ROOT, "test/gemeinsam/vorlage-tts-austausch.mjs")).href;
const DIENST_LAEUFT = /laeuft auf http/;
const OHNE_TAGS = "eleven_v4_turbo";
const MIT_TAGS = "eleven_v3";
const UNBEKANNT = "eleven_unbekannt";
const TAG_LISTE = Object.freeze([{ tag: "calm" }]);
const BEFUND_OHNE_TAGS = /agent_configs\/staging\.json: Modell ohne Tags: tts\.model_id "eleven_v4_turbo".*suggested_audio_tags/;
const TTS_BEFUND = /unbekanntes_tts_modell|Modell ohne Tags/;
const befundUnbekannt = (modell) =>
  new RegExp(`agent_configs\\/staging\\.json: unbekanntes_tts_modell: tts\\.model_id "${modell}".*TTS_MODELLE`);

afterEach(removeRoots);

const umgebungMitTts = (tts, datei = "staging.json") => ({
  NODE_OPTIONS: `--import ${AUSTAUSCH_HOOK}`,
  [AUSTAUSCH_DATEI_VARIABLE]: datei,
  [TTS_AUSTAUSCH_VARIABLE]: JSON.stringify(tts),
});

const umgebungMitPrompt = (prompt, datei) => ({
  NODE_OPTIONS: `--import ${AUSTAUSCH_HOOK}`,
  [AUSTAUSCH_DATEI_VARIABLE]: datei,
  [PROMPT_AUSTAUSCH_VARIABLE]: prompt,
});

async function startBricht(env, erwartet) {
  const output = await starteHermesAufPglite({ env }).then(
    async (server) => {
      await server.stop();
      return `Dienst laeuft auf http://localhost:${server.port}`;
    },
    (fehler) => fehler.message,
  );
  assert.match(output, erwartet);
  assert.doesNotMatch(output, DIENST_LAEUFT);
}

const bootBricht = (tts, erwartet, datei) => startBricht(umgebungMitTts(tts, datei), erwartet);

function pruefeVorlage(vorlage) {
  const root = makeRoot(TMP_PREFIX);
  writeJson(root, VORLAGE, vorlage);
  writeRegisteredDefinition(root, "a1.json", { name: "A1", type: "simulation" });
  return checkElevenlabsTests({ rootDir: root });
}

const pruefeTts = (tts) => pruefeVorlage({ conversation_config: { tts } });

function besteht(tts) {
  assert.deepEqual(pruefeTts(tts), { ok: true, findings: [] });
}

function genauEinBefund({ ok, findings }, erwartet) {
  assert.equal(ok, false, joined(findings));
  assert.equal(findings.length, 1, joined(findings));
  assert.match(findings[0], erwartet);
}

test("Start: ein Modell ohne Tags mit vorgeschlagenen Audio-Tags beendet den Dienst", async () => {
  await bootBricht(
    { model_id: OHNE_TAGS, suggested_audio_tags: TAG_LISTE },
    /staging\.json: Modell ohne Tags: tts\.model_id "eleven_v4_turbo"/,
  );
});

test("Start: ein unbekanntes TTS-Modell in staging.json beendet den Dienst und nennt die Datei", async () => {
  await bootBricht({ model_id: UNBEKANNT }, /staging\.json: unbekanntes_tts_modell: tts\.model_id "eleven_unbekannt"/);
});

test("Start: ein unbekanntes TTS-Modell in produktion.json beendet den Dienst auch ohne Produktions-ID und nennt die Datei", async () => {
  await bootBricht(
    { model_id: UNBEKANNT },
    /produktion\.json: unbekanntes_tts_modell: tts\.model_id "eleven_unbekannt"/,
    "produktion.json",
  );
});

test("Start: ein Prompt in produktion.json, der get_consult in keinem Abschnitt nennt, beendet den Dienst und nennt die Datei", async () => {
  await startBricht(
    umgebungMitPrompt("Ein Auftrag ohne Rueckfrage-Abschnitt.", "produktion.json"),
    /produktion\.json: der Prompt nennt get_consult in keinem Abschnitt/,
  );
});

test("Start: ein Modell mit Tags und Tag-Liste laeuft", async () => {
  const server = await starteHermesAufPglite({ env: umgebungMitTts({ model_id: MIT_TAGS, suggested_audio_tags: TAG_LISTE }) });
  try {
    const antwort = await abrufMitFrist(`${server.localUrl}/healthz`);
    assert.equal(antwort.status, HTTP_OK);
  } finally {
    await server.stop();
  }
});

test("elevenlabs:check: eleven_v4_turbo mit Tag-Liste ist ein Befund", () => {
  genauEinBefund(pruefeTts({ model_id: OHNE_TAGS, suggested_audio_tags: TAG_LISTE }), BEFUND_OHNE_TAGS);
});

test("elevenlabs:check: eleven_v4_turbo mit leerer Tag-Liste besteht", () => {
  besteht({ model_id: OHNE_TAGS, suggested_audio_tags: [] });
});

test("elevenlabs:check: eleven_v4_turbo ohne Tag-Liste besteht", () => {
  besteht({ model_id: OHNE_TAGS });
});

test("elevenlabs:check: eleven_v4_turbo mit null statt Tag-Liste besteht", () => {
  besteht({ model_id: OHNE_TAGS, suggested_audio_tags: null });
});

test("elevenlabs:check: eleven_v3 mit Tag-Liste besteht", () => {
  besteht({ model_id: MIT_TAGS, suggested_audio_tags: TAG_LISTE });
});

test("elevenlabs:check: eleven_v3_conversational mit Tag-Liste besteht", () => {
  besteht({ model_id: "eleven_v3_conversational", suggested_audio_tags: TAG_LISTE });
});

test("elevenlabs:check: ein unbekanntes Modell ist ein Befund", () => {
  genauEinBefund(pruefeTts({ model_id: UNBEKANNT, suggested_audio_tags: [] }), befundUnbekannt(UNBEKANNT));
});

test("elevenlabs:check: ein Name aus dem Objekt-Prototyp gilt nicht als bekanntes Modell", () => {
  genauEinBefund(pruefeTts({ model_id: "constructor" }), befundUnbekannt("constructor"));
});

test("elevenlabs:check: ein tts-Block ohne model_id ist ein Befund", () => {
  genauEinBefund(pruefeTts({ suggested_audio_tags: [] }), befundUnbekannt("undefined"));
});

test("elevenlabs:check: eine staging.json ohne tts-Block ist ein Befund", () => {
  genauEinBefund(pruefeVorlage({ conversation_config: {} }), befundUnbekannt("undefined"));
});

test("Die ausgelieferte staging.json hat keinen Befund zum TTS-Modell", () => {
  const { findings } = checkElevenlabsTests();
  assert.deepEqual(
    findings.filter((befund) => TTS_BEFUND.test(befund)),
    [],
  );
});

test("Rotprobe: die ausgelieferte staging.json mit Tag-Liste bekommt in elevenlabs:check genau einen Befund dazu", () => {
  const root = makeRoot(TMP_PREFIX);
  cpSync(join(ROOT, PROJEKT), join(root, PROJEKT), { recursive: true });
  const vorher = new Set(checkElevenlabsTests({ rootDir: root }).findings);

  const datei = join(root, VORLAGE);
  writeFileSync(datei, mitAusgetauschtemTts(readFileSync(datei, "utf8"), { suggested_audio_tags: TAG_LISTE }));

  const { ok, findings } = checkElevenlabsTests({ rootDir: root });
  const dazu = findings.filter((befund) => !vorher.has(befund));
  genauEinBefund({ ok, findings: dazu }, BEFUND_OHNE_TAGS);
});

test("Laufzeit: bei einem Modell ausserhalb von TTS_MODELLE geht nur der klammerfreie Text an den Anbieter", async () => {
  const { out, voiceIds } = await runPlayTtsProbe([say("[calm] Hallo"), say("Zweiter Satz")]);
  assert.equal(voiceIds.length, 1);
  assert.equal(out[0].text, "Hallo");
  assert.equal(out[0].audioUrl, undefined);
  assert.equal(out[1].audioUrl, "https://agent.test/voice/tts/probe-token-abc");
});
