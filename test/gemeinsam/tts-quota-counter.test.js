import { test } from "node:test";
import assert from "node:assert/strict";
import { makeDefaultState, recordTtsCharacters, platformTtsUsageView } from "../../src/store/state-ops.js";
import { emptyPlatformTtsUsage } from "../../src/store.js";
import { say } from "../../src/begriffe/directives.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { makePgTestStore } from "../pg-helpers.js";
import { recordingStreamFetch } from "../helpers/fake-tts-stream.mjs";
import { ladeSprachdienste } from "../../src/elevenlabs/registry.ts";

const { makeDirectiveSynth } = await ladeSprachdienste();

const CFG = { ttsCharacterQuota: 1000, ttsCharacterQuotaWarnPercent: 75, ttsQuotaCycleAnchorDay: 3 };
const AUG_ISO = "2026-08-15T10:00:00.000Z";
const SEP_EARLY_ISO = "2026-09-02T00:00:00.000Z";
const SEP_ANCHOR_ISO = "2026-09-03T00:00:00.000Z";
const OCT_ISO = "2026-10-15T00:00:00.000Z";

const leereAnsicht = () => ({ platformTtsUsage: emptyPlatformTtsUsage(), kostenstelleZeichen: 0 });

test("der Grundzustand traegt keinen Plattform-Zeichenzaehler mehr, er steht nur in der Datenbank", () => {
  assert.equal(Object.keys({ ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] }).includes("platformTtsUsage"), false);
});

test("(a) Zaehlung bei Erfolg: drei Aufrufe im selben Zyklus akkumulieren", () => {
  const s = leereAnsicht();
  recordTtsCharacters(s, 100, CFG, AUG_ISO);
  recordTtsCharacters(s, 100, CFG, AUG_ISO);
  recordTtsCharacters(s, 100, CFG, AUG_ISO);
  assert.equal(platformTtsUsageView(s, CFG, AUG_ISO).characters, 300);
});

test("(c) genau EINE Warnung je Zyklus (Schwelle 750 von 1000)", () => {
  const s = leereAnsicht();
  assert.equal(recordTtsCharacters(s, 700, CFG, AUG_ISO).warning, null, "700 < 750 -> keine Warnung");
  const crossing = recordTtsCharacters(s, 100, CFG, AUG_ISO);
  assert.deepEqual(crossing.warning, { characters: 800, quota: 1000, cycleKey: "2026-08" });
  const again = recordTtsCharacters(s, 50, CFG, AUG_ISO);
  assert.equal(again.warning, null, "zweite Ueberschreitung im selben Zyklus meldet NICHT erneut (kein SMS-Spam)");
});

test("(d) Folgemonat, aber VOR dem Zyklus-Anker: kein Reset, weiterlaufen", () => {
  const s = leereAnsicht();
  recordTtsCharacters(s, 400, CFG, AUG_ISO);
  const result = recordTtsCharacters(s, 50, CFG, SEP_EARLY_ISO);
  assert.equal(result.changed, true);
  assert.equal(platformTtsUsageView(s, CFG, SEP_EARLY_ISO).characters, 450, "kein Reset vor dem Anker-Tag");
});

test("(e) Zukunfts-Schluessel setzt den Zaehler NICHT zurueck (Clock-Skew-Riegel, Muster P4)", () => {
  const s = leereAnsicht();
  recordTtsCharacters(s, 500, CFG, OCT_ISO);
  const result = recordTtsCharacters(s, 30, CFG, AUG_ISO);
  assert.equal(result.changed, true);
  assert.equal(platformTtsUsageView(s, CFG, AUG_ISO).characters, 530, "akkumuliert weiter auf dem Zukunfts-Schluessel, kein Rueckwaerts-Reset");
});

test("(g) Rollover GENAU am Anker-Tag: neuer Zyklus, Zaehler startet frisch", () => {
  const s = leereAnsicht();
  recordTtsCharacters(s, 400, CFG, AUG_ISO);
  recordTtsCharacters(s, 77, CFG, SEP_ANCHOR_ISO);
  const view = platformTtsUsageView(s, CFG, SEP_ANCHOR_ISO);
  assert.equal(view.cycleKey, "2026-09");
  assert.equal(view.characters, 77, "der alte Zyklus-Wert (400) zaehlt NICHT mit");
});

test("(h) unlesbare Uhr OHNE je gestempelten Anker: No-op, kein Phantom-Zaehler", () => {
  const s = leereAnsicht();
  const result = recordTtsCharacters(s, 100, CFG, "kaputt");
  assert.equal(result.changed, false);
  assert.equal(s.platformTtsUsage.characters, 0);
});

test("(h2) unlesbare Uhr NACH vorhandenem Anker: kein Reset (Riegel faellt auf storedKey zurueck)", () => {
  const s = leereAnsicht();
  recordTtsCharacters(s, 200, CFG, AUG_ISO);
  const result = recordTtsCharacters(s, 100, CFG, "kaputt");
  assert.equal(result.changed, true, "storedKey vorhanden -> kein No-op");
  assert.equal(platformTtsUsageView(s, CFG, AUG_ISO).characters, 300, "akkumuliert weiter, keine kaputte Uhr resettet");
});

test("(i) Warn-Prozent 0: nie eine Warnung, egal wie hoch der Verbrauch", () => {
  const s = leereAnsicht();
  const cfgNoWarn = { ...CFG, ttsCharacterQuotaWarnPercent: 0 };
  const result = recordTtsCharacters(s, 999_999, cfgNoWarn, AUG_ISO);
  assert.equal(result.warning, null);
});

test("(j3) pg-Rundlauf (PGlite): recordTtsCharacters -> save -> reopen -> Zeile hydriert (Singleton id=1)", async () => {
  const { store, db } = await makePgTestStore();
  await store.recordTtsCharacters(222, AUG_ISO);
  await store.save();
  const rows = (await db.query("SELECT id, cycle_key, characters, warned_cycle FROM platform_tts_usage")).rows;
  assert.equal(rows.length, 1, "Singleton-Tabelle: genau eine Zeile (id=1)");
  assert.equal(Number(rows[0].characters), 222);
  assert.equal(rows[0].cycle_key, "2026-08");

  const runner = { withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }) };
  const { makePgStore } = await import("../../src/store/pg.js");
  const reopened = makePgStore(runner);
  await reopened.init();
  const view = await reopened.platformTtsUsageView(AUG_ISO);
  assert.equal(view.characters, 222, "der Zaehler ueberlebt Re-Init aus der DB");
});

test("(j4) pg-Bestand ohne Zeile (frische DB, kein Seed) hydriert den inerten Default", async () => {
  const { store } = await makePgTestStore();
  const view = await store.platformTtsUsageView(AUG_ISO);
  assert.equal(view.characters, 0);
});

const PUBLIC_URL = "https://agent.test";

function fakeTtsStore() {
  return { put: () => "fixed-token" };
}

function fakeSynthConfig() {
  return withConfigNamespaces({
    publicUrl: PUBLIC_URL,
    elevenLabsPlayTts: {
      enabled: true,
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

function fakeStoreSpy() {
  const calls = [];
  return {
    calls,
    recordTtsCharacters(chars, nowIso) {
      calls.push({ chars, nowIso });
      return null;
    },
  };
}

async function withFakeFetch(fetchImpl, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

const FAKE_AUDIO_CHUNK = new Uint8Array([1, 2, 3]);
function okFetch() {
  return recordingStreamFetch({ chunks: [FAKE_AUDIO_CHUNK] }).fetchImpl;
}

function failFetch() {
  return async () => ({ ok: false, status: 500, text: async () => "boom" });
}

test("(b1) Synth-FAIL zaehlt NICHT: store.recordTtsCharacters wird nie aufgerufen", async () => {
  const store = fakeStoreSpy();
  const onQuotaWarning = () => assert.fail("onQuotaWarning haette nie aufgerufen werden duerfen");
  const { synthesizeDirectiveAudio } = makeDirectiveSynth({
    config: fakeSynthConfig(),
    ttsStore: fakeTtsStore(),
    store,
    onQuotaWarning,
  });
  const directives = [say("Guten Tag")];
  await withFakeFetch(failFetch(), () => synthesizeDirectiveAudio({ provider: "telnyx" }, directives));
  assert.equal(store.calls.length, 0, "der Fehlerpfad (Azure-<Say>-Fallback) verbucht keine Zeichen");
});

test("(b2) Synth-OK zaehlt genau EINMAL mit der Zeichenzahl des gesprochenen Texts", async () => {
  const store = fakeStoreSpy();
  const { synthesizeDirectiveAudio } = makeDirectiveSynth({
    config: fakeSynthConfig(),
    ttsStore: fakeTtsStore(),
    store,
    onQuotaWarning: () => {},
  });
  const text = "Guten Tag";
  const directives = [say(text)];
  await withFakeFetch(okFetch(), () => synthesizeDirectiveAudio({ provider: "telnyx" }, directives));
  assert.equal(store.calls.length, 1, "genau EIN Zaehl-Aufruf fuer den einen erfolgreichen Synth");
  assert.equal(store.calls[0].chars, text.length, "die Zeichenzahl ist die des gesprochenen Texts");
});

test("(b3) Warnung aus recordTtsCharacters wird an onQuotaWarning durchgereicht", async () => {
  const store = { recordTtsCharacters: () => ({ characters: 800, quota: 1000, cycleKey: "2026-08" }) };
  let seen = null;
  const { synthesizeDirectiveAudio } = makeDirectiveSynth({
    config: fakeSynthConfig(),
    ttsStore: fakeTtsStore(),
    store,
    onQuotaWarning: (w) => {
      seen = w;
    },
  });
  await withFakeFetch(okFetch(), () => synthesizeDirectiveAudio({ provider: "telnyx" }, [say("Hallo")]));
  assert.deepEqual(seen, { characters: 800, quota: 1000, cycleKey: "2026-08" });
});

function realPlatformCounterStore(s, cfg) {
  return { recordTtsCharacters: (chars, nowIso) => recordTtsCharacters(s, chars, cfg, nowIso).warning };
}

function synthFor(store) {
  return makeDirectiveSynth({
    config: fakeSynthConfig(),
    ttsStore: fakeTtsStore(),
    store,
    onQuotaWarning: () => {},
  }).synthesizeDirectiveAudio;
}


test("GAP-09 (SOLL, rot): die Summe der tenant-gekeyten TTS-Zeichen deckt den Plattform-Zaehler", async () => {
  const s = leereAnsicht();
  const text = "Guten Tag";
  const nowIso = new Date().toISOString();

  await withFakeFetch(okFetch(), () =>
    synthFor(realPlatformCounterStore(s, CFG))({ provider: "telnyx" }, [say(text)]),
  );

  const platformCharacters = platformTtsUsageView(s, CFG, nowIso).characters;
  assert.equal(platformCharacters, text.length, "Vorbedingung: der Play-TTS-Pfad hat gezaehlt");
  assert.equal(
    s.kostenstelleZeichen,
    platformCharacters,
    "kein einziges der plattformweit verbuchten Zeichen ist einem Tenant zugeordnet",
  );
});

const TINY_QUOTA_CFG = { ...CFG, ttsCharacterQuota: 10 };
const QUOTA_OVERSHOOT_FACTOR = 2;

test("GAP-09 (SOLL, rot): ist das TTS-Kontingent erschoepft, tritt ein definierter Zustand ein", async () => {
  const s = leereAnsicht();
  const nowIso = new Date().toISOString();
  recordTtsCharacters(s, TINY_QUOTA_CFG.ttsCharacterQuota * QUOTA_OVERSHOOT_FACTOR, TINY_QUOTA_CFG, nowIso);
  assert.ok(
    platformTtsUsageView(s, TINY_QUOTA_CFG, nowIso).characters > TINY_QUOTA_CFG.ttsCharacterQuota,
    "Vorbedingung: das Kontingent ist ueberschritten",
  );

  const providerCalls = [];
  const countingOkFetch = async (...args) => {
    providerCalls.push(args);
    return okFetch()(...args);
  };
  const [directive] = await withFakeFetch(countingOkFetch, () =>
    synthFor(realPlatformCounterStore(s, TINY_QUOTA_CFG))({ provider: "telnyx" }, [say("Hallo")]),
  );

  const gesperrt = providerCalls.length === 0;
  const degradiert = directive.audioUrl === undefined;
  assert.ok(
    gesperrt || degradiert,
    "ueber 100 % laeuft der Play-TTS-Pfad unveraendert weiter - weder Sperre noch Degradation, " +
      "also unbegrenzte Overage auf dem ElevenLabs-Konto",
  );
});
