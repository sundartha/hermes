import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { beendeAnruf, ergebnisSchreiben, erzeugeTexte } from "../../src/anrufe/eingang.ts";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import {
  CONV_ID,
  HTTP_OK,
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
const KOSTEN_USD = 0.1;
const HTTP_ABGELEHNT = 422;
const ABRUFE_BIS_AUFGABE = 3;
const ZEITGRENZE_MS = 120_000;

const fertigesGespraech = (felder = {}) => ({ conversation_id: CONV_ID, status: "done", transcript: [], metadata: { call_duration_secs: ANBIETER_DAUER_S }, analysis: {}, ...felder });
const laufendesGespraech = (felder = {}) => ({ conversation_id: CONV_ID, status: "in-progress", transcript: [], metadata: {}, ...felder });

function aufbau({ eingehend = false } = {}) {
  const state = leererZustand();
  const call = eingehend ? seedInboundElCall(state, { answeredVorS: LAUFZEIT_S }) : seedAusgehenderElCall(state, { answeredVorS: LAUFZEIT_S, mitGespraech: true });
  const { store } = baueHarness(state);
  const gespeichert = { ergebnisse: [], zaehlungen: [], anker: [], aufgaben: [], belege: [], fristen: [] };
  const { recordProviderCallResult, addActionItem, endCallRecord, setCallEndedAt } = store;
  const abfrage = new EventEmitter();
  const melde = (ergebnis) => {
    abfrage.emit("aenderung");
    return ergebnis;
  };
  Object.assign(store, {
    recordProviderCallResult: (id, ergebnis) => {
      gespeichert.ergebnisse.push(ergebnis);
      return recordProviderCallResult(id, ergebnis);
    },
    addActionItem: (id, text, typ) => {
      gespeichert.aufgaben.push([text, typ]);
      return addActionItem(id, text, typ);
    },
    recordElDetectorCounts: (_id, zahlen) => gespeichert.zaehlungen.push(zahlen),
    trueUpAnsweredAt: (_id, iso) => gespeichert.anker.push(iso),
    recordCallCostEvidence: (beleg) => gespeichert.belege.push(beleg),
    setzeAbfrageFrist: async (frist) => melde(gespeichert.fristen.push(frist)),
    endCallRecord: (id, status) => melde(endCallRecord(id, status)),
    setCallEndedAt: (id, status, iso) => melde(setCallEndedAt(id, status, iso)),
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

async function beimAnbieter({ gespraech, loeschStatus = HTTP_OK }, lauf) {
  const abrufe = [];
  let fehler;
  const meldungen = await captureConsole(async () => {
    fehler = await fehlerausgabeVonAsync(() =>
      withFetch(async (url, init) => {
        if (init.method === "DELETE") return { ok: loeschStatus === HTTP_OK, status: loeschStatus, json: async () => ({}) };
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

test("Beim Beenden zieht die Anbieter-Dauer den Beginn der Buchung nicht nach, ohne Stimmenzahl zu melden", async () => {
  const { gespeichert } = await beendeUeberAnbieter(fertigesGespraech({ analysis: { transcript_summary: "Kurz besprochen." } }));

  assert.deepEqual(gespeichert.anker, [], "answeredAt kommt allein aus call.answered, die Dauer von ElevenLabs schreibt keinen Anker");
  assert.deepEqual(gespeichert.zaehlungen, [{ elTags: 0, elB1: 0 }]);
  assert.deepEqual(gespeichert.ergebnisse, [{ summary: "Kurz besprochen.", objectiveAchieved: "unclear" }]);
});

test("Eine leere Anbieter-Zusammenfassung und eine fehlende Auswertung werden als keine Zusammenfassung gesichert", async () => {
  for (const analysis of [{ transcript_summary: "" }, undefined]) {
    const { gespeichert } = await beendeUeberAnbieter(fertigesGespraech({ analysis }));

    assert.deepEqual(gespeichert.ergebnisse, [{ summary: null, objectiveAchieved: "unclear" }]);
  }
});

test("Ein eingehender Anruf uebernimmt keine Anbieter-Zusammenfassung und reift den Kostenbeleg nach", async () => {
  const gespraech = fertigesGespraech({
    transcript: [{ role: "user", message: "Auf Wiederhoeren" }],
    analysis: { transcript_summary: "Nicht uebernehmen." },
    metadata: { call_duration_secs: ANBIETER_DAUER_S, cost_fiat: KOSTEN_USD },
  });
  const { call, el, gespeichert } = aufbau({ eingehend: true });

  await beimAnbieter({ gespraech }, () => el.awaitAndPersistInboundElResult(call.id));

  assert.deepEqual(gespeichert.ergebnisse, [{ summary: null, objectiveAchieved: "unclear" }]);
  assert.deepEqual(zeilenDes(call), [["caller", "Auf Wiederhoeren"]]);
  assert.deepEqual(gespeichert.belege.filter(({ betragMikroCents }) => betragMikroCents > 0).map(({ nachreifbar }) => nachreifbar), [true]);
});

test("Ein noch laufendes Gespraech wird beim Beenden eines eingehenden Anrufs nicht gesichert, sondern gemeldet", async () => {
  const { call, el, gespeichert } = aufbau({ eingehend: true });
  const gespraech = laufendesGespraech({ transcript: [{ role: "user", message: "Moment" }] });

  const { abrufe, meldungen } = await beimAnbieter({ gespraech }, () => el.awaitAndPersistInboundElResult(call.id));

  assert.equal(abrufe.length, ABRUFE_BIS_AUFGABE);
  assert.deepEqual(gespeichert.ergebnisse, []);
  assert.deepEqual(zeilenDes(call), []);
  assert.deepEqual(meldungen, [`[el-inbound] Ergebnis beim Beenden nicht abrufbar (call=${call.id})`]);
});

test("Naechste Schritte werden mit Datum oder Uhrzeit ein Termin, sonst eine Aufgabe", async () => {
  const tabelle = [
    [{ appointment_date: { value: "2026-03-03" } }, "appointment"],
    [{ appointment_time: { value: "10:30" } }, "appointment"],
    [{ amount: { value: 12 } }, "todo"],
  ];
  for (const [felder, typ] of tabelle) {
    const data_collection_results = { ...felder, next_steps: { value: "Unterlagen mitbringen" } };

    const { gespeichert } = await beendeUeberAnbieter(fertigesGespraech({ analysis: { data_collection_results } }));

    assert.deepEqual(gespeichert.aufgaben, [["Unterlagen mitbringen", typ]]);
  }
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
    assert.equal(gespeichert.ergebnisse.length, 1);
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

test("Gesprochene Klammern beim Produktions-Agenten und doppelte Ankuendigungen werden mit Anzahl und Marken gemeldet", async () => {
  const transcript = [
    { role: "agent", message: "Klar, ich buche den Termin am Montag. Okay, den Termin am Montag buche ich." },
    { role: "agent", message: "[lacht] Bis dann [seufzt] [lacht]" },
  ];

  const { call, fehler } = await mitAgentDatei("produktion.json", () => beendeUeberAnbieter(fertigesGespraech({ transcript })));

  assert.deepEqual(
    fehler.filter((zeile) => zeile.startsWith("[el-tags]") || zeile.startsWith("[el-b1]")),
    [
      `[el-tags] call=${call.id} treffer=3 marken=[lacht],[seufzt] - der Agent hat Klammerausdruecke GESPROCHEN. Quellen pruefen: tts.suggested_audio_tags und turn.soft_timeout_config am Agenten.`,
      `[el-b1] call=${call.id} treffer=1 cues=klar+okay zeilen=0 - der Agent hat denselben Inhalt doppelt angekuendigt (B1). Heuristik, NUR Diagnose.`,
    ],
  );
});

test("Ein abgelehnter Ergebnisabruf nennt die Anbieter-Meldung und ein abgelehntes Loeschen den Status", async () => {
  const { call, el } = aufbau();

  const { meldungen, fehler } = await beimAnbieter(
    { gespraech: () => fehlerAntwort(ERROR_ENVELOPES.notFound), loeschStatus: HTTP_ABGELEHNT },
    () => el.endActiveCall(call.id),
  );

  assert.deepEqual(fehler, [`[el-outbound] Ergebnisabruf fehlgeschlagen (call=${call.id}): ElevenLabs Gespraechsabruf fehlgeschlagen: HTTP 404`]);
  assert.deepEqual(meldungen, [`[el-outbound] Loeschversuch beim Anbieter fehlgeschlagen (call=${call.id}) status=422`]);
});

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
  const { abrufe, call, gespeichert } = await frageWiederholtAb(t, () => {
    throw new Error("Netz weg");
  });

  assert.ok(abrufe.length > ABRUFE_BIS_AUFGABE);
  assert.equal(call.failureReason ?? null, null);
  assert.deepEqual(gespeichert.anker, []);
});

test("Die Abfrage laesst ein laufendes Gespraech offen und beendet es erst mit dem fertigen Ergebnis", { timeout: ZEITGRENZE_MS }, async (t) => {
  const aufbauten = aufbau();
  const { call, gespeichert } = aufbauten;
  let antwort = laufendesGespraech({ transcript: [{ role: "agent", message: "Guten Tag" }] });

  const { fehler } = await beimAnbieter({ gespraech: () => okAntwort(antwort) }, async () => {
    await abfragenBis(t, { ...aufbauten, callId: call.id }, () => gespeichert.fristen.length > ABRUFE_BIS_AUFGABE);
    assert.equal(call.status, "active");
    assert.deepEqual(gespeichert.ergebnisse, []);
    assert.deepEqual(zeilenDes(call), [["agent", "Guten Tag"]]);
    antwort = fertigesGespraech({ transcript: antwort.transcript });
    await abfragenBis(t, { ...aufbauten, callId: call.id }, () => call.status !== "active");
  });

  assert.equal(call.status, "completed");
  assert.equal(gespeichert.ergebnisse.length, 1);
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

async function mitAbgelehnten(lauf) {
  const abgelehnt = [];
  const nimmAuf = (grund) => abgelehnt.push(grund);
  const bisherige = process.listeners("unhandledRejection");
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", nimmAuf);
  try {
    await lauf(abgelehnt);
  } finally {
    process.removeListener("unhandledRejection", nimmAuf);
    for (const listener of bisherige) process.on("unhandledRejection", listener);
  }
}

test("Nur ein Fristabbruch beim Sichern haelt den Anruf offen, jeder andere Schreibfehler wird gemeldet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const analysis = { data_collection_results: { next_steps: { value: "Unterlagen mitbringen" } } };
  for (const frist of [true, false]) {
    const { state, call, el, store, abfrage } = aufbau();
    const schreibfehler = Object.assign(new Error("Schreiben abgebrochen"), { frist });
    store.addActionItem = () => {
      throw schreibfehler;
    };

    await mitAbgelehnten(async (abgelehnt) => {
      const { fehler } = await beimAnbieter({ gespraech: fertigesGespraech({ analysis }) }, async () => {
        const ausgabe = console.error;
        let abrufGescheitert = false;
        console.error = (...teile) => {
          if (String(teile[0]).includes("[el-outbound] Ergebnisabruf unerwartet gescheitert")) abrufGescheitert = true;
          ausgabe(...teile);
          abfrage.emit("aenderung");
        };
        try {
          await el.abfrageDurchLauf(call.id);
          await warteBis(t, { quellen: [abfrage] }, () => abrufGescheitert || call.status !== "active");
        } finally {
          console.error = ausgabe;
        }
      });

      assert.deepEqual(abgelehnt, []);
      assert.equal(fehler.some((zeile) => zeile.includes("[el-outbound] Ergebnisabruf unerwartet gescheitert") && zeile.includes(`call=${call.id}`) && zeile.includes("Schreiben abgebrochen")), frist);
      assert.equal(call.status, frist ? "active" : "completed");
      assert.equal(fehler.some((zeile) => zeile.includes("Anbieter-Ergebnis nicht gesichert")), !frist);
    });
    beendeAktiveCalls(state);
  }
});

function baueStart({ store = pinStore(), config = pinConfig() } = {}) {
  return elevenlabsOutbound().makeElevenLabsOutbound({
    texte: erzeugeTexte(),
    store,
    config,
    beendeAnruf,
    ergebnisSchreiben,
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

test("Die Startzeile nennt die Laenge der wirklich uebergebenen Eroeffnung", async () => {
  for (const gesagt of [undefined, "Schon gesagt."]) {
    let inhalt;
    const meldungen = await captureConsole(async () => {
      inhalt = await baueStart().initInhaltFor(pinCallMitZeile(), gesagt);
    });
    const uebergeben = gesagt ? inhalt.dynamic_variables.eroeffnung_gesagt : inhalt.conversation_config_override.agent.first_message ?? inhalt.dynamic_variables.eroeffnung;

    assert.ok(uebergeben.length > 0);
    assert.ok(meldungen.some((zeile) => zeile.includes(` eroeffnung laenge=${uebergeben.length} `)), meldungen.join("\n"));
  }
});

test("Der Vorspann spricht die Eroeffnung mit dem Namen des Auftraggebers", async () => {
  const gesprochen = [];
  const synthese = async (text) => {
    gesprochen.push(text);
    return { ok: false };
  };

  await captureConsole(() => elevenlabsOutbound().makeVorspannErzeuger({ store: pinStore(), texte: erzeugeTexte(), synthese })(pinCallMitZeile()));

  assert.equal(gesprochen.length, 1);
  assert.match(gesprochen[0], /Pin Testowner/);
});

test("Scheitert die Wache des Medienwegs, nennt die Zeile den Anruf und den Grund und der Abruf laeuft weiter", async () => {
  const { call, store, gespeichert } = aufbau();
  const config = pinConfig();
  Object.defineProperty(config.voice.elevenLabsOutbound, "erwarteterMedienweg", {
    get: () => {
      throw new Error("Weg unlesbar");
    },
  });
  const el = baueStart({ store, config: { ...config, voice: { ...config.voice, elevenLabsOutbound: config.voice.elevenLabsOutbound } } });

  const { fehler } = await beimAnbieter({ gespraech: fertigesGespraech() }, () => el.endActiveCall(call.id));

  assert.deepEqual(fehler.filter((zeile) => zeile.startsWith("[el-medienweg]")), [`[el-medienweg] Wache gescheitert (call=${call.id}): Weg unlesbar`]);
  assert.equal(gespeichert.ergebnisse.length, 1);
});

function urteilMit(summarizeCall) {
  const beendet = [];
  const finishCall = async (call) => {
    beendet.push(call.id);
    return "fertig";
  };
  const mitUrteil = elevenlabsOutbound().mitAuftragsurteil({ finishCall, summarizeCall });
  const call = { id: "call_urteil", status: "completed", costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI };
  return { beendet, lauf: () => mitUrteil(call) };
}

test("Scheitert die Zusammenfassung, steht ihre Meldung im Log und der Abschluss laeuft", async () => {
  const tabelle = [[new Error("Modell weg"), "[summary] Modell weg"], ["nur Text", "[summary] undefined"]];
  for (const [grund, zeile] of tabelle) {
    const { beendet, lauf } = urteilMit(() => Promise.reject(grund));
    let ergebnis;

    const fehler = await fehlerausgabeVonAsync(async () => {
      ergebnis = await lauf();
    });

    assert.deepEqual(fehler, [zeile]);
    assert.equal(ergebnis, "fertig");
    assert.deepEqual(beendet, ["call_urteil"]);
  }
});

test("Scheitert die Zusammenfassung ohne Grund, schliesst der Anruf trotzdem ab", async () => {
  for (const grund of [null, undefined]) {
    const { beendet, lauf } = urteilMit(() => Promise.reject(grund));

    const fehler = await fehlerausgabeVonAsync(lauf);

    assert.deepEqual(fehler, ["[summary] undefined"]);
    assert.deepEqual(beendet, ["call_urteil"]);
  }
});
