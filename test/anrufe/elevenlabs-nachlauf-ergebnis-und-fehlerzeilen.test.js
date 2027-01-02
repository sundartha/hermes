import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { beendeAnruf, erzeugeTexte, makeSpeicherTexteErzeugt } from "../../src/anrufe/eingang.ts";
import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import { offeneArbeitAbwarten } from "../../src/utils/eingang.ts";
import {
  CONV_ID,
  baueElMitStore,
  baueHarness,
  beendeAktiveCalls,
  fehlerAntwort,
  leererZustand,
  okAntwort,
  seedAusgehenderElCall,
  seedInboundElCall,
} from "../_iel-inbound-harness.js";
import { fehlerausgabeVonAsync } from "../gemeinsam/fehlerausgabe.js";
import { pinCallMitZeile, pinConfig, pinStore } from "../helpers/elevenlabs-anrufstart-attrappe.mjs";
import { captureConsole, withFetch } from "../helpers.js";
import { mitAgentDatei } from "../helpers/mit-agent-datei.mjs";
import { warteBis } from "../pg-helpers.js";
import { ERROR_ENVELOPES } from "../fixtures/elevenlabs-conversations.js";

const LAUFZEIT_S = 60;
const ANBIETER_DAUER_S = 30;
const ENDE = "2026-08-15T10:00:00.000Z";
const ZWEITES_GESPRAECH = "conv_zweiter_anruf";
const ABRUFE_BIS_AUFGABE = 3;
const ZEITGRENZE_MS = 120_000;
const EINE_ANGEFANGENE_MINUTE = 1;

const fertigesGespraech = (felder = {}) => ({ conversation_id: CONV_ID, status: "done", transcript: [], metadata: { call_duration_secs: ANBIETER_DAUER_S }, analysis: {}, ...felder });
const laufendesGespraech = (felder = {}) => ({ conversation_id: CONV_ID, status: "in-progress", transcript: [], metadata: {}, ...felder });

function aufbau({ eingehend = false } = {}) {
  const state = leererZustand();
  const call = eingehend ? seedInboundElCall(state, { answeredVorS: LAUFZEIT_S }) : seedAusgehenderElCall(state, { answeredVorS: LAUFZEIT_S, mitGespraech: true });
  const { store } = baueHarness(state);
  const gespeichert = { zaehlungen: [], fristen: [] };
  const { beendeAnrufEinmal } = store;
  const abfrage = new EventEmitter();
  const melde = (ergebnis) => {
    abfrage.emit("aenderung");
    return ergebnis;
  };
  Object.assign(store, {
    recordElDetectorCounts: (_id, zahlen) => gespeichert.zaehlungen.push(zahlen),
    setzeAbfrageFrist: async (frist) => melde(gespeichert.fristen.push(frist)),
    beendeAnrufEinmal: async (id, ende) => melde(await beendeAnrufEinmal(id, ende)),
  });
  return { state, call, store, gespeichert, abfrage, el: baueElMitStore(store) };
}

async function abfragenBis(t, { el, abfrage, callId }, bedingung) {
  let angestossen = false;
  const naechsterLauf = () => {
    if (angestossen) return;
    angestossen = true;
    setImmediate(() => {
      angestossen = false;
      if (!bedingung()) void el.abfrageDurchLauf(callId);
    });
  };
  await warteBis(t, { quellen: [abfrage] }, () => bedingung() || void naechsterLauf());
}

const zeilenDes = (call) => call.transcript.map(({ role, text }) => [role, text]);

async function beimAnbieter({ gespraech }, lauf) {
  const abrufe = [];
  let fehler;
  const meldungen = await captureConsole(async () => {
    fehler = await fehlerausgabeVonAsync(() =>
      withFetch(async (url, init) => {
        if (init.method === "DELETE") return okAntwort({});
        abrufe.push(String(url));
        return typeof gespraech === "function" ? gespraech(String(url)) : okAntwort(gespraech);
      }, lauf),
    );
  });
  return { abrufe, meldungen, fehler };
}

async function beendeUeberAnbieter(gespraech, aufbauten = aufbau()) {
  const { call } = aufbauten;
  call.endedAt = ENDE;
  const protokoll = await beimAnbieter({ gespraech }, () => aufbauten.el.endActiveCall(aufbauten.call.id));
  return { ...aufbauten, ...protokoll };
}

test("Beim Beenden bleibt der Beginn der Buchung das Abheben, auch wenn ElevenLabs eine kuerzere Dauer nennt; die Stimmenzahl fehlt, und die Kurzfassung von ElevenLabs wird nicht uebernommen", async () => {
  const aufbauten = aufbau();
  aufbauten.call.answeredAt = "2026-08-15T09:59:00.000Z";

  const { call, gespeichert } = await beendeUeberAnbieter(fertigesGespraech({ analysis: { transcript_summary: "Kurz besprochen." } }), aufbauten);

  assert.equal(call.answeredAt, "2026-08-15T09:59:00.000Z");
  assert.deepEqual(gespeichert.zaehlungen, [{ elTags: 0, elB1: 0 }]);
  assert.equal(call.summary, null);
  assert.equal(call.objectiveAchieved ?? null, null);
});

test("Ein eingehender Anruf uebernimmt keine Anbieter-Zusammenfassung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const gespraech = fertigesGespraech({
    transcript: [{ role: "user", message: "Auf Wiederhoeren" }],
    analysis: { transcript_summary: "Nicht uebernehmen." },
    metadata: { call_duration_secs: ANBIETER_DAUER_S },
  });
  const { call, el, abfrage } = aufbau({ eingehend: true });

  await beimAnbieter({ gespraech }, () => abfragenBis(t, { el, abfrage, callId: call.id }, () => call.status !== "active"));

  assert.equal(call.summary, null);
  assert.deepEqual(zeilenDes(call), [["caller", "Auf Wiederhoeren"]]);
});

test("Nur Anbieter-Zeilen mit Text werden Transkript, leere und fehlende Eintraege nicht", async () => {
  const transcript = [null, { role: "agent", message: "Guten Tag" }, { role: "user", message: "" }, { role: "user" }, { role: "user", message: "Hallo" }];

  const { call, fehler } = await beendeUeberAnbieter(fertigesGespraech({ transcript }));

  assert.deepEqual(zeilenDes(call), [["agent", "Guten Tag"], ["caller", "Hallo"]]);
  assert.deepEqual(fehler, []);
});

test("Ohne Transkript oder mit leerem Transkript entsteht keine Zeile und das Ergebnis wird gesichert", async () => {
  for (const transcript of [undefined, null, []]) {
    const { call, gespeichert, fehler } = await beendeUeberAnbieter(fertigesGespraech({ transcript }));

    assert.deepEqual(zeilenDes(call), []);
    assert.deepEqual(gespeichert.zaehlungen, [{ elTags: 0, elB1: 0 }]);
    assert.deepEqual(fehler, []);
  }
});

test("Schon gespeicherte Anbieter-Zeilen werden nicht verdoppelt, abweichende Rolle oder abweichender Text schon angehaengt", async () => {
  const tabelle = [
    [["agent", "Guten Tag"], [["agent", "Guten Tag"], ["caller", "Hallo"]]],
    [["caller", "Guten Tag"], [["caller", "Guten Tag"], ["agent", "Guten Tag"], ["caller", "Hallo"]]],
    [["agent", "Anderer Satz"], [["agent", "Anderer Satz"], ["agent", "Guten Tag"], ["caller", "Hallo"]]],
  ];
  for (const [[rolle, text], erwartet] of tabelle) {
    const aufbauten = aufbau();
    aufbauten.store.addTranscript(aufbauten.call.id, rolle, text);
    const transcript = [{ role: "agent", message: "Guten Tag" }, { role: "user", message: "Hallo" }];

    await beendeUeberAnbieter(fertigesGespraech({ transcript }), aufbauten);

    assert.deepEqual(zeilenDes(aufbauten.call), erwartet);
  }
});

test("Gesprochene Klammern und doppelte Ankuendigungen des Produktions-Agenten stehen als Anzahl am Anruf", async () => {
  const transcript = [
    { role: "agent", message: "Klar, ich buche den Termin am Montag. Okay, den Termin am Montag buche ich." },
    { role: "agent", message: "[lacht] Bis dann [seufzt] [lacht]" },
  ];

  const { gespeichert } = await mitAgentDatei("produktion.json", () => beendeUeberAnbieter(fertigesGespraech({ transcript })));

  assert.deepEqual(gespeichert.zaehlungen, [{ elTags: 3, elB1: 1 }]);
});

test("Liefert ElevenLabs das Transkript als Text statt als Liste, endet der Anruf trotzdem und wird genau einmal gebucht", { timeout: ZEITGRENZE_MS }, async () => {
  const state = leererZustand();
  const call = seedAusgehenderElCall(state, { answeredVorS: ANBIETER_DAUER_S, mitGespraech: true });
  const { einLauf, gebucht } = baueHarness(state);

  await beimAnbieter({ gespraech: fertigesGespraech({ transcript: "Guten Tag. Hallo." }) }, async () => {
    await einLauf(call.id);
    await offeneArbeitAbwarten();
  });

  assert.deepEqual({ status: call.status, gebuchteMinuten: gebucht }, { status: "completed", gebuchteMinuten: [EINE_ANGEFANGENE_MINUTE] });
});

for (const { fall, gespraech, grund } of [
  { fall: "eine Dauer von 30 Sekunden", gespraech: { metadata: { call_duration_secs: 30 } }, grund: null },
  { fall: "30 Sekunden zu einem noch laufenden Gespraech", gespraech: { status: "in-progress", metadata: { call_duration_secs: 30 } }, grund: null },
  { fall: "die Dauer 0", gespraech: { metadata: { call_duration_secs: 0 } }, grund: "call_duration_secs_zero_not_answered" },
  { fall: "die Dauer 0 mit einem Fehler", gespraech: { status: "failed", metadata: { call_duration_secs: 0, error: { code: 403, reason: "Forbidden" } } }, grund: "provider_rejected_before_answer" },
  { fall: "keine Dauer", gespraech: { metadata: {} }, grund: "call_duration_secs_unusable" },
  { fall: "gar keine Angaben zum Anruf", gespraech: { metadata: null }, grund: "call_duration_secs_unusable" },
  { fall: "die Dauer als Text", gespraech: { metadata: { call_duration_secs: "30" } }, grund: "call_duration_secs_unusable" },
  { fall: "eine negative Dauer", gespraech: { metadata: { call_duration_secs: -5 } }, grund: "call_duration_secs_unusable" },
]) {
  test(`Meldet ElevenLabs beim Beenden ${fall}, steht als Grund fuer die unklare Dauer am Anruf: ${grund ?? "keiner"}`, async () => {
    const { call } = await beendeUeberAnbieter(fertigesGespraech(gespraech));

    assert.equal(call.answeredUnclearReason, grund);
  });
}

async function frageWiederholtAb(t, antwort) {
  const aufbauten = aufbau();
  const { abrufe } = await beimAnbieter({ gespraech: antwort }, () => abfragenBis(t, { ...aufbauten, callId: aufbauten.call.id }, () => aufbauten.call.status !== "active" || aufbauten.gespeichert.fristen.length > ABRUFE_BIS_AUFGABE * 3));
  return { ...aufbauten, abrufe };
}

test("Dauerhafte Abruf-Fehler beenden den Anruf mit dem Status des Anbieters im Fehlergrund", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { call } = await frageWiederholtAb(t, () => fehlerAntwort(ERROR_ENVELOPES.notFound));

  assert.equal(call.failureReason, "result-unknown:poll-provider-404");
  assert.equal(call.status, "failed");
});

test("Abruf-Fehler ohne Anbieter-Status beenden den Anruf nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { abrufe, call } = await frageWiederholtAb(t, () => {
    throw new Error("Netz weg");
  });

  assert.ok(abrufe.length > ABRUFE_BIS_AUFGABE);
  assert.equal(call.failureReason ?? null, null);
});

test("Die Abfrage laesst ein laufendes Gespraech offen und beendet es erst mit dem fertigen Ergebnis", { timeout: ZEITGRENZE_MS }, async (t) => {
  const aufbauten = aufbau();
  const { call, gespeichert } = aufbauten;
  let antwort = laufendesGespraech({ transcript: [{ role: "agent", message: "Guten Tag" }] });

  const { fehler } = await beimAnbieter({ gespraech: () => okAntwort(antwort) }, async () => {
    await abfragenBis(t, { ...aufbauten, callId: call.id }, () => gespeichert.fristen.length > ABRUFE_BIS_AUFGABE);
    assert.equal(call.status, "active");
    assert.deepEqual(gespeichert.zaehlungen, []);
    assert.deepEqual(zeilenDes(call), [["agent", "Guten Tag"]]);
    antwort = fertigesGespraech({ transcript: antwort.transcript });
    await abfragenBis(t, { ...aufbauten, callId: call.id }, () => call.status !== "active");
  });

  assert.equal(call.status, "completed");
  assert.equal(gespeichert.zaehlungen.length, 1);
  assert.deepEqual(fehler.filter((zeile) => zeile.includes("nicht gesichert")), []);
});

test("Ein beendeter Anruf wird nicht mehr beim Anbieter abgefragt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const aufbauten = aufbau();
  const { state, call, el, store, gespeichert } = aufbauten;
  const zweiter = seedAusgehenderElCall(state, { answeredVorS: LAUFZEIT_S, mitGespraech: true });
  zweiter.elevenlabsConversationId = ZWEITES_GESPRAECH;
  store.endCallRecord(call.id, "completed");

  const { abrufe } = await beimAnbieter({ gespraech: laufendesGespraech() }, async () => {
    await el.abfrageDurchLauf(call.id);
    await abfragenBis(t, { ...aufbauten, callId: zweiter.id }, () => gespeichert.fristen.length > ABRUFE_BIS_AUFGABE);
  });
  beendeAktiveCalls(state);

  assert.deepEqual(abrufe.filter((url) => url.endsWith(CONV_ID)), []);
  assert.ok(abrufe.some((url) => url.endsWith(ZWEITES_GESPRAECH)), abrufe.join(" "));
});

function baueStart({ store = pinStore(), config = pinConfig() } = {}) {
  return elevenlabsOutbound().makeElevenLabsOutbound({
    texte: erzeugeTexte(makeSpeicherTexteErzeugt()),
    store,
    config,
    beendeAnruf,
    ergebnisSchreiben: async () => {},
    terminateAndBillCall: async () => {},
    billThunk: () => async () => {},
    finishCall: async () => {},
  });
}

test("Die Hoechstdauer im Anrufstart folgt dem Anruf, ohne eigene Dauer gilt der ElevenLabs-Hoechstwert 7200", async () => {
  const tabelle = [[120, "120"], [900, "900"], [0, "7200"], [null, "7200"], [undefined, "7200"]];
  for (const [maxDurationS, erwartet] of tabelle) {
    const inhalt = await baueStart().initInhaltFor({ ...pinCallMitZeile(), maxDurationS });

    assert.equal(inhalt.dynamic_variables.call_limit_s, erwartet);
  }
});

test("Der Vorspann spricht die Eroeffnung mit dem Namen des Auftraggebers", async () => {
  const gesprochen = [];
  const synthese = async (text) => {
    gesprochen.push(text);
    return { ok: false };
  };

  await captureConsole(() => elevenlabsOutbound().makeVorspannErzeuger({ store: pinStore(), texte: erzeugeTexte(makeSpeicherTexteErzeugt()), synthese })(pinCallMitZeile()));

  assert.equal(gesprochen.length, 1);
  assert.match(gesprochen[0], /Pin Testowner/);
});

test("Scheitert die Wache des Medienwegs, ist das Gespraech trotzdem am Anruf gespeichert", async () => {
  const { call, store } = aufbau();
  const config = pinConfig();
  Object.defineProperty(config.voice.elevenLabsOutbound, "erwarteterMedienweg", {
    get: () => {
      throw new Error("Weg unlesbar");
    },
  });
  const el = baueStart({ store, config: { ...config, voice: { ...config.voice, elevenLabsOutbound: config.voice.elevenLabsOutbound } } });

  await beimAnbieter({ gespraech: fertigesGespraech({ transcript: [{ role: "user", message: "Hallo" }] }) }, () => el.endActiveCall(call.id));

  assert.deepEqual(zeilenDes(call), [["caller", "Hallo"]]);
});
