import assert from "node:assert/strict";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/billing/kostenarten.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import { makeCallFinish } from "../../src/telephony/call-finish.ts";
import { makePgTestStore } from "../pg-helpers.js";

const ANGENOMMEN = "2026-01-01T10:00:07.000Z";
const GESPRAECH = [{ role: "agent", text: "Hallo", at: ANGENOMMEN }];
const AUFGABEN = ["Angebot schicken", "Rueckruf am Montag"];

async function aufbau() {
  const { store } = await makePgTestStore();
  const modell = { aufrufe: 0, ergebnis: () => ({ summary: "Termin vereinbart", actionItems: AUFGABEN }) };
  const summarizeCall = async (call) => {
    modell.aufrufe += 1;
    const parsed = modell.ergebnis(call);
    await modell.beimAufruf?.(call, parsed);
    return parsed;
  };
  const abschluss = makeCallFinish({
    store,
    config: { billing: { paymentEnabled: false }, privacy: {} },
    metering: { recordVoiceMinuteMeter: () => {}, reconcileVoiceBudget: async () => {} },
    messaging: () => ({ sendSms: async () => {} }),
    summarizeCall,
    audit: () => {},
    metrics: { logCallCapacity: () => {} },
  });
  const finishCall = elevenlabsOutbound().mitAuftragsurteil({ finishCall: abschluss.finishCall, summarizeCall });
  const ohneUrteil = abschluss.finishCall;
  const call = store.createCall({ direction: "outbound", from: "+15005550006", to: "+4915112345678", tenantId: BOOTSTRAP_TENANT_ID });
  Object.assign(call, {
    language: "de",
    status: "completed",
    transcript: GESPRAECH,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
  });
  return { store, modell, finishCall, ohneUrteil, call };
}

function ersetze(store, call, felder = {}) {
  const calls = store.load().calls;
  const neu = { ...call, ...felder };
  calls.splice(calls.indexOf(call), 1, neu);
  return neu;
}

const meldungen = (store, callId) => store.load().notifications.filter((n) => n.callId === callId);
function aufgabenTexte(store, callId) {
  const { actionItems } = store.load();
  return actionItems.filter((a) => a.callId === callId).map((a) => a.text);
}

test("Wird der Anruf waehrend der Zusammenfassung ersetzt, gibt es einen Modellaufruf und je Aufgabe einen Eintrag", async () => {
  const { store, modell, finishCall, call } = await aufbau();
  modell.beimAufruf = async (alt, parsed) => {
    const neu = ersetze(store, alt, { summary: parsed.summary });
    for (const text of parsed.actionItems) await store.addActionItem(neu.id, text, "todo");
  };
  await finishCall(call);
  assert.equal(modell.aufrufe, 1);
  assert.deepEqual(aufgabenTexte(store, call.id).sort(), [...AUFGABEN].sort());
  assert.equal(meldungen(store, call.id).length, 1);
});

test("Hat der Speicherstand schon eine Zusammenfassung, ruft der Abschluss das Modell nicht auf und liefert sie samt Aufgaben", async () => {
  const { store, modell, ohneUrteil, call } = await aufbau();
  for (const text of AUFGABEN) await store.addActionItem(call.id, text, "todo");
  ersetze(store, call, { summary: "Schon im Speicher" });
  await ohneUrteil(call);
  assert.equal(modell.aufrufe, 0);
  const [meldung] = meldungen(store, call.id);
  assert.match(meldung.body, /Schon im Speicher/);
  assert.deepEqual(aufgabenTexte(store, call.id).sort(), [...AUFGABEN].sort());
});

test("Fehlt der Datensatz im Speicherstand, zaehlt die Zusammenfassung am gehaltenen Objekt", async () => {
  const { store, modell, ohneUrteil, call } = await aufbau();
  call.summary = "Am Objekt";
  modell.beimAufruf = () => {};
  const calls = store.load().calls;
  calls.splice(calls.indexOf(call), 1);
  await ohneUrteil(call);
  assert.equal(modell.aufrufe, 0);
  assert.match(meldungen(store, call.id)[0].body, /Am Objekt/);
});

test("Fehlt der Datensatz und das Objekt hat keine Zusammenfassung, gibt es genau einen Modellaufruf im Abschluss", async () => {
  const { store, modell, ohneUrteil, call } = await aufbau();
  const calls = store.load().calls;
  calls.splice(calls.indexOf(call), 1);
  await ohneUrteil(call);
  assert.equal(modell.aufrufe, 1);
});
