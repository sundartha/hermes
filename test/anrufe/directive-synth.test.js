import { NUR_PRODUKTION_TTS } from "../gemeinsam/produktion-stimme-anders.mjs";
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import fs from "node:fs";
import { config as globalConfig } from "../../src/config.ts";
import { say, gather, hangup, VOICE_PROFILE } from "../../src/begriffe/directives.ts";
import { PROVIDER_WEBHOOK_HARDCUT_MS } from "../../src/begriffe/turn-budget.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { playTtsVoiceIdsFor, PROBE_PLATTFORM_STIMME } from "../helpers/play-tts-stimm-probe.mjs";
import { deferred, recordingStreamFetch } from "../helpers/fake-tts-stream.mjs";
import { pruefeNaht } from "../gemeinsam/naht-frist.mjs";
import { ladeSprachdienste } from "../../src/elevenlabs/registry.ts";

const { makeDirectiveSynth } = await ladeSprachdienste();

const UNSUPPORTED_PROVIDER = "altanbieter";

const PUBLIC_URL = "https://agent.test";
const FIXED_TOKEN = "fixed-token-abc";
const EXPECTED_PUT_CALLS_FOR_GATHER_AND_SAY = 2;

function fakeTtsStore() {
  const putCalls = [];
  return {
    putCalls,
    put(audio) {
      putCalls.push(audio);
      return FIXED_TOKEN;
    },
  };
}

function fakeCounterStore() {
  return { recordTtsCharacters: () => null };
}
function noopQuotaWarning() {
  assert.fail("onQuotaWarning haette in dieser Datei nie aufgerufen werden duerfen");
}

function fakeConfig({ enabled }) {
  return withConfigNamespaces({
    publicUrl: PUBLIC_URL,
    elevenLabsPlayTts: {
      enabled,
      apiKey: "sk_test_should_never_leak",
      voiceId: "voice123",
      model: "eleven_flash_v2_5",
      apiBase: "https://api.elevenlabs.io",
      outputFormat: "mp3_44100_128",
      synthTimeoutMs: 2000,
      synthTotalTimeoutMs: 10000,
    },
  });
}

function withFakeFetch(fetchImpl, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  return fn().finally(() => {
    globalThis.fetch = original;
  });
}

function throwingFetch() {
  throw new Error("fetch haette nie aufgerufen werden duerfen (Kosten-/Scope-Gate)");
}

function okFetch() {
  return recordingStreamFetch().fetchImpl;
}

function failFetch() {
  return async () => ({ ok: false, status: 500, text: async () => "boom" });
}

test("Flag AUS -> Direktiven referenz-identisch zurueck, kein put, kein fetch", async () => {
  const ttsStore = fakeTtsStore();
  const { synthesizeDirectiveAudio } = makeDirectiveSynth({
    config: fakeConfig({ enabled: false }),
    ttsStore,
    store: fakeCounterStore(),
    onQuotaWarning: noopQuotaWarning,
  });
  const directives = [say("Hallo")];
  const call = { provider: "telnyx" };
  await withFakeFetch(throwingFetch, async () => {
    const out = await synthesizeDirectiveAudio(call, directives);
    assert.equal(out, directives, "referenz-identisch");
  });
  assert.equal(ttsStore.putCalls.length, 0);
});

test("Anbieter ohne Play-TTS-Faehigkeit (Flag AN) -> Direktiven unveraendert, kein put, kein fetch", async () => {
  const ttsStore = fakeTtsStore();
  const { synthesizeDirectiveAudio } = makeDirectiveSynth({
    config: fakeConfig({ enabled: true }),
    ttsStore,
    store: fakeCounterStore(),
    onQuotaWarning: noopQuotaWarning,
  });
  const directives = [say("Hallo")];
  const call = { provider: UNSUPPORTED_PROVIDER };
  await withFakeFetch(throwingFetch, async () => {
    const out = await synthesizeDirectiveAudio(call, directives);
    assert.equal(out, directives, "referenz-identisch");
  });
  assert.equal(ttsStore.putCalls.length, 0);
});

test("Telnyx + Flag AN + Synth-OK -> GATHER bekommt promptAudioUrl, SAY bekommt audioUrl, EIN put je sprechender Direktive", async () => {
  const ttsStore = fakeTtsStore();
  const { synthesizeDirectiveAudio } = makeDirectiveSynth({
    config: fakeConfig({ enabled: true }),
    ttsStore,
    store: fakeCounterStore(),
    onQuotaWarning: noopQuotaWarning,
  });
  const call = { provider: "telnyx" };
  const directives = [say("Guten Tag"), gather({ promptText: "Wie kann ich helfen?", action: "/voice/turn" })];
  const out = await withFakeFetch(okFetch(), () => synthesizeDirectiveAudio(call, directives));
  assert.equal(out[0].audioUrl, `${PUBLIC_URL}/voice/tts/${FIXED_TOKEN}`);
  assert.equal(out[1].promptAudioUrl, `${PUBLIC_URL}/voice/tts/${FIXED_TOKEN}`);
  assert.equal(
    ttsStore.putCalls.length,
    EXPECTED_PUT_CALLS_FOR_GATHER_AND_SAY,
    "genau ein put je sprechender Direktive",
  );
});

test("Telnyx + Flag AN -> Voice-ID der Vorabsynthese ist fuer DE/FR/EN die eine Stimme, nicht die globale Plattform-Stimme", async () => {
  const [fr, en, de] = await playTtsVoiceIdsFor([
    VOICE_PROFILE.FR_FEMALE_NEURAL,
    VOICE_PROFILE.EN_FEMALE_NEURAL,
    VOICE_PROFILE.DE_FEMALE_NEURAL,
  ]);
  assert.equal(fr, "cqPdIo76zSHFDcSZpFov", "FR spricht die eine Stimme");
  assert.equal(en, "cqPdIo76zSHFDcSZpFov", "EN spricht die eine Stimme");
  assert.equal(de, "cqPdIo76zSHFDcSZpFov", "DE spricht die eine Stimme");
  assert.ok(
    ![fr, en, de].includes(PROBE_PLATTFORM_STIMME),
    "keine Sprache faellt mehr auf die globale Plattform-Stimme zurueck (Anruf-7-Defekt)",
  );
});

test("VOICE-12 - TTS-Stimme ist fuer alle Sprachen dieselbe eine ID (Messpunkt: Play-TTS-Vorabsynthese)", async () => {
  const profiles = [
    VOICE_PROFILE.DE_FEMALE_NEURAL,
    VOICE_PROFILE.FR_FEMALE_NEURAL,
    VOICE_PROFILE.EN_FEMALE_NEURAL,
  ];
  const ids = await playTtsVoiceIdsFor(profiles);
  assert.deepEqual(ids, ["cqPdIo76zSHFDcSZpFov", "cqPdIo76zSHFDcSZpFov", "cqPdIo76zSHFDcSZpFov"]);
});

test("Telnyx + Flag AN + Synth-FAIL -> Liste unveraendert (Fail-safe -> Azure-Say), kein put", async () => {
  const ttsStore = fakeTtsStore();
  const { synthesizeDirectiveAudio } = makeDirectiveSynth({
    config: fakeConfig({ enabled: true }),
    ttsStore,
    store: fakeCounterStore(),
    onQuotaWarning: noopQuotaWarning,
  });
  const call = { provider: "telnyx" };
  const directives = [say("Guten Tag")];
  const out = await withFakeFetch(failFetch(), () => synthesizeDirectiveAudio(call, directives));
  assert.deepEqual(out[0], directives[0], "Direktive bleibt unveraendert -> Azure-<Say>");
  assert.equal(ttsStore.putCalls.length, 0);
});

test("Telnyx + Flag AN + nicht-sprechende Direktive gemischt mit sprechender -> nur EIN Synth-Call", async () => {
  const ttsStore = fakeTtsStore();
  const { synthesizeDirectiveAudio } = makeDirectiveSynth({
    config: fakeConfig({ enabled: true }),
    ttsStore,
    store: fakeCounterStore(),
    onQuotaWarning: noopQuotaWarning,
  });
  const call = { provider: "telnyx" };
  const hangupDirective = hangup();
  const directives = [hangupDirective, say("Auf Wiedersehen")];
  const out = await withFakeFetch(okFetch(), () => synthesizeDirectiveAudio(call, directives));
  assert.equal(out[0], hangupDirective, "hangup unveraendert");
  assert.equal(out[1].audioUrl, `${PUBLIC_URL}/voice/tts/${FIXED_TOKEN}`);
  assert.equal(ttsStore.putCalls.length, 1, "genau ein Synth-Call fuer die eine sprechende Direktive");
});

async function synthMitStrom(directives, { eingangMs, beendeStrom, vorher = true }) {
  const ttsStore = fakeTtsStore();
  const { synthesizeDirectiveAudio } = makeDirectiveSynth({
    config: fakeConfig({ enabled: true }),
    ttsStore,
    store: fakeCounterStore(),
    onQuotaWarning: noopQuotaWarning,
  });
  const restGate = deferred();
  const { fetchImpl } = recordingStreamFetch({ restGate: restGate.promise });
  if (vorher) beendeStrom(restGate);
  const out = await withFakeFetch(fetchImpl, () => synthesizeDirectiveAudio({ provider: "telnyx" }, directives, eingangMs));
  if (!vorher) beendeStrom(restGate);
  return { out, ttsStore };
}

const reisstAb = (restGate) => restGate.reject(new Error("stream broke"));
const endetNormal = (restGate) => restGate.resolve();

test("Dokument endet mit Hangup, Strom reisst ab -> kein Play, der Azure-Say bleibt (Fehlersatz, Verabschiedung)", async () => {
  const directives = [say("Auf Wiedersehen"), hangup()];
  const { out, ttsStore } = await synthMitStrom(directives, { beendeStrom: reisstAb });
  assert.equal(out[0], directives[0]);
  assert.equal(ttsStore.putCalls.length, 0);
});

test("Dokument endet mit Hangup, Strom reisst ab -> Warnzeile nennt den Grund und den Azure-Fallback", async () => {
  const warn = mock.method(console, "warn", () => {});
  try {
    await synthMitStrom([say("Auf Wiedersehen"), hangup()], { beendeStrom: reisstAb });
    const zeilen = warn.mock.calls.map((aufruf) => aufruf.arguments.join(" "));
    assert.ok(zeilen.some((zeile) => /Satz vor dem Auflegen unvollstaendig oder zu spaet -> Azure-Fallback/.test(zeile)), zeilen.join("\n"));
  } finally {
    warn.mock.restore();
  }
});

test("Dokument ohne Hangup, Strom reisst ab -> Play streamt weiter (Gespraechsrunde)", async () => {
  const { out, ttsStore } = await synthMitStrom([say("Guten Tag")], { beendeStrom: reisstAb });
  assert.equal(out[0].audioUrl, `${PUBLIC_URL}/voice/tts/${FIXED_TOKEN}`);
  assert.equal(ttsStore.putCalls.length, 1);
});

test("Dokument endet mit Hangup, Strom noch offen, Webhook-Eingang liegt schon lange zurueck -> kein Play, der Say bleibt", async () => {
  const eingangMs = Date.now() - PROVIDER_WEBHOOK_HARDCUT_MS;
  const directives = [say("Auf Wiedersehen"), hangup()];
  const { out, ttsStore } = await synthMitStrom(directives, { eingangMs, beendeStrom: endetNormal, vorher: false });
  assert.equal(out[0], directives[0]);
  assert.equal(ttsStore.putCalls.length, 0);
});

const NAHT_GESAMTFRIST_MS = 7777;

test("Sprachsynthese: ohne eingereichtes fetch geht die Anfrage mit der Gesamtfrist hinaus", () =>
  pruefeNaht(
    () =>
      makeDirectiveSynth({
        config: withConfigNamespaces({
          elevenLabsPlayTts: {
            apiKey: "k",
            voiceId: "v",
            model: "m",
            apiBase: "https://el.test",
            outputFormat: "mp3_44100_128",
            synthTimeoutMs: 100,
            synthTotalTimeoutMs: NAHT_GESAMTFRIST_MS,
          },
        }),
        ttsStore: {},
        store: { platformTtsUsageView: () => ({ characters: 0, quota: 1_000_000 }), recordTtsCharacters: () => null },
        onQuotaWarning: () => {},
      }).synthesizeVorspann("Hallo", "voice_1"),
    [NAHT_GESAMTFRIST_MS],
  ));

function synthMitAblage(put) {
  return makeDirectiveSynth({
    config: fakeConfig({ enabled: true }),
    ttsStore: { put },
    store: fakeCounterStore(),
    onQuotaWarning: noopQuotaWarning,
  });
}

test("Satz-URL traegt den Token, den die asynchrone Ablage liefert", async () => {
  const { synthesizeDirectiveAudio } = synthMitAblage(async () => "token-aus-der-ablage");
  const out = await withFakeFetch(okFetch(), () => synthesizeDirectiveAudio({ provider: "telnyx" }, [say("Guten Tag")]));
  assert.equal(out[0].audioUrl, `${PUBLIC_URL}/voice/tts/token-aus-der-ablage`);
});

test("Scheitert die Ablage, bleibt die Direktive ohne Abruf-URL (Azure-Stimme)", async () => {
  const { synthesizeDirectiveAudio } = synthMitAblage(async () => {
    throw new Error("db weg");
  });
  const stumm = mock.method(console, "error", () => {});
  const out = await withFakeFetch(okFetch(), () => synthesizeDirectiveAudio({ provider: "telnyx" }, [say("Guten Tag")]));
  stumm.mock.restore();
  assert.equal(out.length, 1);
  assert.equal(out[0].audioUrl, undefined);
  assert.equal(out[0].text, "Guten Tag");
});

const NIE_FERTIG = () => new Promise(() => {});
const EINGANG_VOR_DER_FRIST = () => Date.now() - PROVIDER_WEBHOOK_HARDCUT_MS;
function haltOffeneLeitung() {
  const leitung = createServer().listen(0);
  return () => leitung.close();
}

async function mitStummerAblage(put, directives, eingangMs) {
  const { synthesizeDirectiveAudio } = synthMitAblage(put);
  const stumm = [mock.method(console, "warn", () => {}), mock.method(console, "log", () => {})];
  const leitungSchliessen = haltOffeneLeitung();
  try {
    return await withFakeFetch(okFetch(), () => synthesizeDirectiveAudio({ provider: "telnyx" }, directives, eingangMs));
  } finally {
    leitungSchliessen();
    stumm.forEach((m) => m.mock.restore());
  }
}

test("Ablage haengt, Turn-Frist abgelaufen -> Say bleibt ohne Abruf-URL (Azure-Stimme)", async () => {
  const directives = [say("Guten Tag")];
  const out = await mitStummerAblage(NIE_FERTIG, directives, EINGANG_VOR_DER_FRIST());
  assert.equal(out[0], directives[0]);
  assert.equal(out[0].audioUrl, undefined);
});

test("Ablage haengt, Turn-Frist abgelaufen -> Warnung nennt den Azure-Fallback der Ablage", async () => {
  const warnungen = [];
  const { synthesizeDirectiveAudio } = synthMitAblage(NIE_FERTIG);
  const stumm = [
    mock.method(console, "warn", (zeile) => warnungen.push(zeile)),
    mock.method(console, "log", () => {}),
  ];
  const leitungSchliessen = haltOffeneLeitung();
  try {
    await withFakeFetch(okFetch(), () =>
      synthesizeDirectiveAudio({ provider: "telnyx" }, [say("Guten Tag")], EINGANG_VOR_DER_FRIST()),
    );
  } finally {
    leitungSchliessen();
    stumm.forEach((m) => m.mock.restore());
  }
  assert.deepEqual(warnungen, ["[play-tts] Ablage zu spaet -> Azure-Fallback"]);
});

test("Ablage haengt bei Dokument mit Hangup, Turn-Frist abgelaufen -> Say bleibt ohne Abruf-URL", async () => {
  const directives = [say("Auf Wiedersehen"), hangup()];
  const out = await mitStummerAblage(NIE_FERTIG, directives, EINGANG_VOR_DER_FRIST());
  assert.equal(out[0], directives[0]);
});

test("Ablage haengt, mehrere Direktiven -> alle fallen zurueck", async () => {
  const directives = [say("Eins"), say("Zwei")];
  const out = await mitStummerAblage(NIE_FERTIG, directives, EINGANG_VOR_DER_FRIST());
  assert.deepEqual(out, directives);
});

test("Ablage fertig innerhalb der Turn-Frist -> Abruf-URL mit Token", async () => {
  const out = await mitStummerAblage(async () => "tok", [say("Guten Tag")], Date.now());
  assert.equal(out[0].audioUrl, `${PUBLIC_URL}/voice/tts/tok`);
});

test("Ablage fertig bei Dokument mit Hangup, innerhalb der Turn-Frist -> Abruf-URL mit Token", async () => {
  const out = await mitStummerAblage(() => "sync", [say("Tschuess"), hangup()], Date.now());
  assert.equal(out[0].audioUrl, `${PUBLIC_URL}/voice/tts/sync`);
});

const STAGING_ID = "agent_8701m438gxj4fxb8htht7e6fa7eb";
const PRODUKTION_ID = "agent_5301kwkh9vv3ezesf100pggfj9rs";
const ttsAus = (datei) =>
  JSON.parse(fs.readFileSync(`elevenlabs/agent_configs/${datei}`, "utf8")).conversation_config.tts;
const STAGING_TTS = ttsAus("staging.json");
const PRODUKTION_TTS = { ...ttsAus("produktion.json"), ...NUR_PRODUKTION_TTS };

async function mitAgentId(agentId, lauf) {
  const ausgehend = globalConfig.voice.elevenLabsOutbound;
  const vorher = ausgehend.agentId;
  ausgehend.agentId = agentId;
  try {
    return await lauf();
  } finally {
    ausgehend.agentId = vorher;
  }
}

async function vorspannKoerper() {
  const aufzeichnung = recordingStreamFetch();
  await withFakeFetch(aufzeichnung.fetchImpl, () =>
    makeDirectiveSynth({
      config: fakeConfig({ enabled: true }),
      ttsStore: {},
      store: { platformTtsUsageView: () => ({ characters: 0, quota: 1_000_000 }), recordTtsCharacters: () => null },
      onQuotaWarning: noopQuotaWarning,
    }).synthesizeVorspann("Hallo", "stimme-des-anrufs"),
  );
  const [, anfrage] = aufzeichnung.calls[0];
  return { url: aufzeichnung.urls[0], body: JSON.parse(anfrage.body) };
}

const stimmeAus = ({ model_id: modell, stability, similarity_boost: aehnlichkeit, speed }) => ({
  model_id: modell,
  voice_settings: { stability, similarity_boost: aehnlichkeit, speed },
});

const VORSPANN_FAELLE = Object.freeze([
  { name: "ohne eigene Agent-ID", agentId: "", tts: STAGING_TTS },
  { name: "unbekannte Agent-ID", agentId: "agent_unbekannt", tts: STAGING_TTS },
  { name: "Staging-Agent", agentId: STAGING_ID, tts: STAGING_TTS },
  { name: "Produktions-Agent", agentId: PRODUKTION_ID, tts: PRODUKTION_TTS },
]);

test("Messwerkzeug: in dieser Datei traegt produktion.json eine andere Stimme als staging.json", () => {
  for (const feld of Object.keys(NUR_PRODUKTION_TTS)) {
    assert.notEqual(PRODUKTION_TTS[feld], STAGING_TTS[feld], feld);
  }
});

test("Vorspann: Modell, stability, similarity_boost und speed stammen aus der Agent-Datei des eigenen Agenten", async () => {
  for (const { name, agentId, tts } of VORSPANN_FAELLE) {
    const { body } = await mitAgentId(agentId, vorspannKoerper);
    const { model_id: modell, voice_settings: stimme } = body;
    assert.deepEqual({ model_id: modell, voice_settings: stimme }, stimmeAus(tts), name);
  }
});

test("Vorspann: ohne eigene Agent-ID spricht er mit speed 1.2 aus staging.json", async () => {
  const { body } = await mitAgentId("", vorspannKoerper);
  assert.equal(STAGING_TTS.speed, 1.2);
  assert.equal(body.model_id, "eleven_v4_turbo");
  assert.deepEqual(body.voice_settings, { stability: 0.65, similarity_boost: 0.75, speed: 1.2 });
});

test("Vorspann: die Stimme bleibt die wirksame Stimme des Anrufs, nicht die der Agent-Datei", async () => {
  const { url } = await vorspannKoerper();
  assert.match(url, /\/v1\/text-to-speech\/stimme-des-anrufs\/stream/);
  assert.doesNotMatch(url, new RegExp(STAGING_TTS.voice_id));
});

const KONTINGENT_ZEICHEN = 1000;

async function vorspannBeiVerbrauch(zeichen) {
  const aufzeichnung = recordingStreamFetch();
  const buchungen = [];
  const ergebnis = await withFakeFetch(aufzeichnung.fetchImpl, () =>
    makeDirectiveSynth({
      config: fakeConfig({ enabled: true }),
      ttsStore: {},
      store: {
        platformTtsUsageView: () => ({ characters: zeichen, quota: KONTINGENT_ZEICHEN }),
        recordTtsCharacters: (anzahl) => {
          buchungen.push(anzahl);
          return null;
        },
      },
      onQuotaWarning: noopQuotaWarning,
    }).synthesizeVorspann("Hallo", "voice_1"),
  );
  return { ergebnis, sprachAnfragen: aufzeichnung.urls, buchungen };
}

test("Ein schon erschoepftes Kontingent verhindert das Synthetisieren des Vorspanns", async () => {
  const { ergebnis, sprachAnfragen, buchungen } = await vorspannBeiVerbrauch(KONTINGENT_ZEICHEN);
  assert.deepEqual(ergebnis, { quotaErschoepft: true });
  assert.deepEqual(sprachAnfragen, []);
  assert.deepEqual(buchungen, []);
});

test("Ein noch nicht erschoepftes Kontingent laesst den Vorspann synthetisieren und buchen", async () => {
  const { ergebnis, sprachAnfragen, buchungen } = await vorspannBeiVerbrauch(KONTINGENT_ZEICHEN - 1);
  assert.equal(ergebnis.ok, true);
  assert.equal(sprachAnfragen.length, 1);
  assert.deepEqual(buchungen, [5]);
});

async function warnungenBeiSynthese(fetchImpl) {
  const warnungen = [];
  const stumm = mock.method(console, "warn", (zeile) => warnungen.push(zeile));
  const { synthesizeDirectiveAudio } = synthMitAblage(() => FIXED_TOKEN);
  try {
    await withFakeFetch(fetchImpl, () => synthesizeDirectiveAudio({ provider: "telnyx" }, [say("Guten Tag")]));
  } finally {
    stumm.mock.restore();
  }
  return warnungen;
}

test("Synthese mit HTTP-Fehler und Text -> Warnung nennt Grund und Detail", async () => {
  assert.deepEqual(await warnungenBeiSynthese(failFetch()), [
    "[play-tts] Synth fehlgeschlagen (http_500: boom) -> Azure-Fallback",
  ]);
});

test("Synthese mit HTTP-Fehler ohne Text -> Warnung nennt nur den Grund", async () => {
  assert.deepEqual(await warnungenBeiSynthese(async () => ({ ok: false, status: 500 })), [
    "[play-tts] Synth fehlgeschlagen (http_500) -> Azure-Fallback",
  ]);
});

test("Synthese ohne lesbaren Strom -> Warnung nennt den Grund", async () => {
  assert.deepEqual(await warnungenBeiSynthese(async () => ({ ok: true, headers: { get: () => "audio/mpeg" } })), [
    "[play-tts] Synth fehlgeschlagen (no_stream) -> Azure-Fallback",
  ]);
});

const URL_PRAEFIX_6184 = "https://agent.test/voice/tts/";

function aufbau6184(model) {
  const puts = [];
  const synth = makeDirectiveSynth({
    config: withConfigNamespaces({
      publicUrl: "https://agent.test",
      elevenLabsPlayTts: {
        enabled: true,
        apiKey: "k",
        voiceId: "v",
        model,
        apiBase: "https://el.test",
        outputFormat: "mp3_44100_128",
        synthTimeoutMs: 2000,
        synthTotalTimeoutMs: 10000,
      },
    }),
    ttsStore: { put: (audio) => (puts.push(audio), `t${String(puts.length)}`) },
    store: { platformTtsUsageView: () => ({ characters: 0, quota: 1_000_000 }), recordTtsCharacters: () => null },
    onQuotaWarning: () => {},
  });
  return { synth, puts };
}

async function mitFetch6184(fn) {
  const rec = recordingStreamFetch();
  const original = globalThis.fetch;
  globalThis.fetch = rec.fetchImpl;
  const zeilen = [];
  const warn = mock.method(console, "warn", (zeile) => zeilen.push(String(zeile)));
  try {
    return { ...(await fn()), rec, zeilen };
  } finally {
    warn.mock.restore();
    globalThis.fetch = original;
  }
}

const call6184 = { provider: "telnyx" };

test("K1: Klammer im Sprechtext bei Modell ohne Tags -> keine Anbieteranfrage, Azure-Text ohne Klammer, andere Direktiven behalten Audio", async () => {
  const { synth } = aufbau6184("eleven_v4_turbo");
  const { out, rec, zeilen } = await mitFetch6184(async () => ({
    out: await synth.synthesizeDirectiveAudio(call6184, [say("Hallo [calm] Welt"), say("Zweiter Satz")]),
  }));
  assert.equal(rec.urls.length, 1, "nur die klammerfreie Direktive geht zum Anbieter");
  assert.equal(out[0].audioUrl, undefined);
  assert.equal(out[0].text, "Hallo Welt");
  assert.equal(out[1].audioUrl, `${URL_PRAEFIX_6184}t1`);
  assert.ok(zeilen.includes("[play-tts] klammer_im_sprechtext -> Azure-Fallback ohne Klammern"));
  assert.ok(zeilen.includes("[el-tags] quelle=hermes-tts treffer=1 modell=eleven_v4_turbo"));
});

test("K1: Klammer im Gather-Text -> promptText ohne Klammer, kein promptAudioUrl", async () => {
  const { synth } = aufbau6184("eleven_v4_turbo");
  const { out, rec } = await mitFetch6184(async () => ({
    out: await synth.synthesizeDirectiveAudio(call6184, [gather({ promptText: "Frage [softly]", action: "/voice/turn" })]),
  }));
  assert.equal(rec.urls.length, 0);
  assert.equal(out[0].promptText, "Frage");
  assert.equal(out[0].promptAudioUrl, undefined);
});

test("K1: Modell mit Tags laesst Klammer durch und schickt den Text unveraendert", async () => {
  const { synth } = aufbau6184("eleven_v3");
  const { out, rec } = await mitFetch6184(async () => ({
    out: await synth.synthesizeDirectiveAudio(call6184, [say("Hallo [calm]")]),
  }));
  const [, gesendet] = rec.calls[0];
  assert.equal(JSON.parse(gesendet.body).text, "Hallo [calm]");
  assert.equal(out[0].audioUrl, `${URL_PRAEFIX_6184}t1`);
});

test("K5: unbekanntes Modell gilt als ohne Tags, klammerfreier Text laeuft weiter", async () => {
  const { synth } = aufbau6184("staging_modell_x");
  const sauber = await mitFetch6184(async () => ({ out: await synth.synthesizeDirectiveAudio(call6184, [say("Hallo")]) }));
  assert.equal(sauber.out[0].audioUrl, `${URL_PRAEFIX_6184}t1`);
  assert.equal(sauber.zeilen.length, 0);
  const klammer = await mitFetch6184(async () => ({ out: await synth.synthesizeDirectiveAudio(call6184, [say("Hallo [calm]")]) }));
  assert.equal(klammer.rec.urls.length, 0);
});

test("K2/K8: Vorspann mit Klammer -> wirft vor dem Anbieter, gegen das gesendete Modell geprueft (nicht gegen cfg.model)", async () => {
  const { synth } = aufbau6184("eleven_v3");
  const rec = recordingStreamFetch();
  const original = globalThis.fetch;
  globalThis.fetch = rec.fetchImpl;
  try {
    await assert.rejects(() => synth.synthesizeVorspann("Hallo [calm]", "voice_1"), /klammer_im_sprechtext/);
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(rec.urls.length, 0);
});

test("K2: Vorspann ohne Klammer wird synthetisiert", async () => {
  const { synth } = aufbau6184("eleven_v3");
  const { result } = await mitFetch6184(async () => ({ result: await synth.synthesizeVorspann("Hallo", "voice_1") }));
  assert.equal(result.ok, true);
});

test("K1: auch bei erschoepftem Kontingent geht der Azure-Text ohne Klammer hinaus", async () => {
  const erschoepft = makeDirectiveSynth({
    config: fakeConfig({ enabled: true }),
    ttsStore: {},
    store: { platformTtsUsageView: () => ({ characters: 2, quota: 1 }), recordTtsCharacters: () => null },
    onQuotaWarning: () => {},
  });
  const { out } = await mitFetch6184(async () => ({
    out: await erschoepft.synthesizeDirectiveAudio(call6184, [say("Hallo [calm]")]),
  }));
  assert.equal(out[0].text, "Hallo");
});

test("K5: Modell eleven_v3_conversational laesst Klammer durch, eleven_v4_turbo und unbekannte Modelle nicht", async () => {
  const ergebnis = {};
  for (const modell of ["eleven_v4_turbo", "eleven_v3", "eleven_v3_conversational", "staging_modell_x", undefined]) {
    const { synth } = aufbau6184(modell);
    const { out, rec } = await mitFetch6184(async () => ({
      out: await synth.synthesizeDirectiveAudio(call6184, [say("Hallo [calm]")]),
    }));
    ergebnis[String(modell)] = { anfragen: rec.urls.length, audio: out[0].audioUrl !== undefined };
  }
  assert.deepEqual(ergebnis, {
    eleven_v4_turbo: { anfragen: 0, audio: false },
    eleven_v3: { anfragen: 1, audio: true },
    eleven_v3_conversational: { anfragen: 1, audio: true },
    staging_modell_x: { anfragen: 0, audio: false },
    undefined: { anfragen: 0, audio: false },
  });
});

test("K1: Klammer am Textanfang bei eleven_v4_turbo -> keine Anbieteranfrage, Azure-Text ohne Klammer", async () => {
  const { synth } = aufbau6184("eleven_v4_turbo");
  const { out, rec } = await mitFetch6184(async () => ({
    out: await synth.synthesizeDirectiveAudio(call6184, [say("[calm] Hallo")]),
  }));
  assert.equal(rec.urls.length, 0);
  assert.equal(out[0].text, "Hallo");
  assert.equal(out[0].audioUrl, undefined);
});

test("andere Synthesefehler als die Klammer: alle Direktiven ohne Audio, Warnung Synthese geworfen, kein klammer_im_sprechtext", async () => {
  const synth = makeDirectiveSynth({
    config: fakeConfig({ enabled: true }),
    ttsStore: { put: () => "t" },
    store: {
      platformTtsUsageView: () => ({ characters: 0, quota: 1_000_000 }),
      recordTtsCharacters: () => {
        throw new Error("zaehler kaputt");
      },
    },
    onQuotaWarning: () => {},
  });
  const fehler = [];
  const err = mock.method(console, "error", (zeile) => fehler.push(String(zeile)));
  let ergebnis;
  try {
    ergebnis = await mitFetch6184(async () => ({
      out: await synth.synthesizeDirectiveAudio(call6184, [say("Erster Satz"), say("Zweiter Satz")]),
    }));
  } finally {
    err.mock.restore();
  }
  assert.equal(ergebnis.out[0].audioUrl, undefined);
  assert.equal(ergebnis.out[1].audioUrl, undefined);
  assert.ok(fehler.includes("[play-tts] Synthese geworfen (zaehler kaputt) -> Azure-Fallback"));
  assert.ok(!ergebnis.zeilen.some((z) => z.includes("klammer_im_sprechtext")));
});

const TEXTE_6441 = Object.freeze([
  ["Termin [ab 10 Uhr", "Termin ab 10 Uhr"],
  ["Termin ab 10 Uhr]", "Termin ab 10 Uhr"],
  ["Termin [ab\n10 Uhr]", "Termin ab\n10 Uhr"],
  ["Hallo [calm] Welt]", "Hallo Welt"],
  ["[calm] Hallo]", "Hallo"],
]);

const synthese6441 = (direktive) => {
  const { synth } = aufbau6184("eleven_v4_turbo");
  return mitFetch6184(async () => ({
    out: await synth.synthesizeDirectiveAudio(call6184, [direktive, say("Zweiter Satz")]),
  }));
};

const gesendet6441 = (rec) => rec.calls.map(([, anfrage]) => JSON.parse(anfrage.body).text);

test("Say mit einzelner oder umbrochener Klammer: keine Anbieteranfrage, Azure spricht den Wortlaut ohne Klammerzeichen", async () => {
  for (const [roh, azure] of TEXTE_6441) {
    const { out, rec } = await synthese6441(say(roh));
    assert.deepEqual(gesendet6441(rec), ["Zweiter Satz"], roh);
    assert.equal(out[0].text, azure, roh);
    assert.equal(out[0].audioUrl, undefined, roh);
    assert.equal(out[1].audioUrl, `${URL_PRAEFIX_6184}t1`, roh);
  }
});

test("Gather mit einzelner oder umbrochener Klammer: keine Anbieteranfrage, Azure fragt ohne Klammerzeichen", async () => {
  for (const [roh, azure] of TEXTE_6441) {
    const { out, rec } = await synthese6441(gather({ promptText: roh, action: "/voice/turn" }));
    assert.deepEqual(gesendet6441(rec), ["Zweiter Satz"], roh);
    assert.equal(out[0].promptText, azure, roh);
    assert.equal(out[0].promptAudioUrl, undefined, roh);
    assert.equal(out[1].audioUrl, `${URL_PRAEFIX_6184}t1`, roh);
  }
});

test("Vorspann mit offener Klammer wird vor jeder Anbieteranfrage mit klammer_im_sprechtext abgelehnt", async () => {
  const { synth } = aufbau6184("eleven_v4_turbo");
  const { rec } = await mitFetch6184(async () => {
    await assert.rejects(synth.synthesizeVorspann("Hallo [calm", "voice_1"), { message: "klammer_im_sprechtext" });
    return {};
  });
  assert.equal(rec.urls.length, 0);
});

test("Antwort ohne Kopfzeilen mit lesbarem Strom -> Audio-URL, Ablage mit Inhaltstyp audio/mpeg", async () => {
  const ttsStore = fakeTtsStore();
  const synth = makeDirectiveSynth({
    config: fakeConfig({ enabled: true }),
    ttsStore,
    store: { platformTtsUsageView: () => ({ characters: 0, quota: 1_000_000 }), recordTtsCharacters: () => null },
    onQuotaWarning: noopQuotaWarning,
  });
  const ohneKopfzeilen = async () => {
    let gelesen = false;
    return {
      ok: true,
      status: 200,
      body: {
        getReader: () => ({
          read: async () => {
            if (gelesen) return { done: true, value: undefined };
            gelesen = true;
            return { done: false, value: new TextEncoder().encode("ID3") };
          },
        }),
      },
    };
  };
  const out = await withFakeFetch(ohneKopfzeilen, () => synth.synthesizeDirectiveAudio({ provider: "telnyx" }, [say("Hallo")]));
  assert.equal(out[0].audioUrl, `${PUBLIC_URL}/voice/tts/${FIXED_TOKEN}`);
  assert.equal(ttsStore.putCalls.length, 1);
  assert.equal(ttsStore.putCalls[0].contentType, "audio/mpeg");
});

test("Synth-Fehler als Text oder als Grund mit Detail wird mit Grund und Detail protokolliert", async () => {
  const synth = makeDirectiveSynth({
    config: fakeConfig({ enabled: true }),
    ttsStore: fakeTtsStore(),
    store: { platformTtsUsageView: () => ({ characters: 0, quota: 1_000_000 }), recordTtsCharacters: () => null },
    onQuotaWarning: noopQuotaWarning,
  });
  const warnungen = [];
  const warnMock = mock.method(console, "warn", (zeile) => warnungen.push(String(zeile)));
  try {
    await withFakeFetch(async () => ({ ok: true, status: 200, body: null }), () =>
      synth.synthesizeDirectiveAudio({ provider: "telnyx" }, [say("Hallo")]),
    );
    await withFakeFetch(async () => ({ ok: false, status: 500, text: async () => "boom" }), () =>
      synth.synthesizeDirectiveAudio({ provider: "telnyx" }, [say("Hallo")]),
    );
  } finally {
    warnMock.mock.restore();
  }
  assert.ok(warnungen.includes("[play-tts] Synth fehlgeschlagen (no_stream) -> Azure-Fallback"));
  assert.ok(warnungen.includes("[play-tts] Synth fehlgeschlagen (http_500: boom) -> Azure-Fallback"));
});

test("Vorspann ohne Kontingentansicht im Store gilt als erschoepft und synthetisiert nicht", async () => {
  const synth = makeDirectiveSynth({
    config: fakeConfig({ enabled: true }),
    ttsStore: fakeTtsStore(),
    store: { recordTtsCharacters: () => null },
    onQuotaWarning: noopQuotaWarning,
  });
  const out = await withFakeFetch(throwingFetch, () => synth.synthesizeVorspann("Hallo", "v"));
  assert.deepEqual(out, { quotaErschoepft: true });
});

test("Dokument endet mit Hangup, Strom noch offen, Frist abgelaufen -> Warnzeile nennt den Azure-Fallback, kein Wurf", async () => {
  const warn = mock.method(console, "warn", () => {});
  try {
    const eingangMs = Date.now() - PROVIDER_WEBHOOK_HARDCUT_MS;
    const directives = [say("Auf Wiedersehen"), hangup()];
    const { out } = await synthMitStrom(directives, { eingangMs, beendeStrom: endetNormal, vorher: false });
    assert.equal(out[0], directives[0]);
    const zeilen = warn.mock.calls.map((aufruf) => aufruf.arguments.join(" "));
    assert.ok(zeilen.some((zeile) => /Satz vor dem Auflegen unvollstaendig oder zu spaet -> Azure-Fallback/.test(zeile)), zeilen.join("\n"));
  } finally {
    warn.mock.restore();
  }
});
