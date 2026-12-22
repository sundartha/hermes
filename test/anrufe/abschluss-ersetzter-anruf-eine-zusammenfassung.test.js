import assert from "node:assert/strict";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import { makeCallFinish } from "../../src/telephony/call-finish.ts";
import { makePgTestStore } from "../pg-helpers.js";

const ANGENOMMEN = "2026-01-01T10:00:07.000Z";
const BEENDET = "2026-01-01T10:01:07.000Z";
const GESPRAECH = [{ role: "agent", text: "Hallo", at: ANGENOMMEN }];
const AUFGABEN = ["Angebot schicken", "Rueckruf am Montag"];

const ZEILE_BEENDEN_SQL = "UPDATE call SET language = $2, status = 'completed', ended_at = $3, cost_profile = $4 WHERE id = $1";
const GESPRAECH_EINTRAGEN_SQL = "INSERT INTO transcript_segment (call_id, tenant_id, role, text, at) VALUES ($1, $2, $3, $4, $5)";
const ZUSAMMENFASSUNG_SETZEN_SQL = "UPDATE call SET summary = $2 WHERE id = $1";

async function aufbau(speicherFuer = (store) => store) {
  const { store, db } = await makePgTestStore();
  const modell = { aufrufe: 0, ergebnis: () => ({ summary: "Termin vereinbart", actionItems: AUFGABEN }) };
  const summarizeCall = async (call) => {
    modell.aufrufe += 1;
    const parsed = modell.ergebnis(call);
    await modell.beimAufruf?.(call, parsed);
    return parsed;
  };
  const abschluss = makeCallFinish({
    store: speicherFuer(store),
    config: { billing: { paymentEnabled: false }, privacy: {} },
    metering: { recordVoiceMinuteMeter: () => {}, reconcileVoiceBudget: async () => {} },
    messaging: () => ({ sendSms: async () => {} }),
    summarizeCall,
    audit: () => {},
    metrics: { logCallCapacity: () => {} },
  });
  const finishCall = elevenlabsOutbound().mitAuftragsurteil({ finishCall: abschluss.finishCall, summarizeCall });
  const ohneUrteil = abschluss.finishCall;
  const angelegt = store.createCall({ direction: "outbound", from: "+15005550006", to: "+4915112345678", tenantId: BOOTSTRAP_TENANT_ID });
  await store.persistCall(angelegt.id);
  const costProfile = KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI;
  await db.query(ZEILE_BEENDEN_SQL, [angelegt.id, "de", BEENDET, costProfile]);
  for (const { role, text, at } of GESPRAECH) {
    await db.query(GESPRAECH_EINTRAGEN_SQL, [angelegt.id, BOOTSTRAP_TENANT_ID, role, text, at]);
  }
  const call = { ...angelegt, language: "de", status: "completed", transcript: GESPRAECH, costProfile };
  const zusammenfassungInZeile = (summary) => db.query(ZUSAMMENFASSUNG_SETZEN_SQL, [call.id, summary]);
  return { store, modell, finishCall, ohneUrteil, call, zusammenfassungInZeile };
}

async function meldungen(store, callId) {
  const { notifications } = await store.exportTenantDataGelesen(BOOTSTRAP_TENANT_ID);
  return notifications.filter((n) => n.callId === callId);
}
async function aufgabenTexte(store, callId) {
  return (await store.callActionItems(callId)).map((a) => a.text);
}

test("Wird der Anruf waehrend der Zusammenfassung ersetzt, gibt es einen Modellaufruf und je Aufgabe einen Eintrag", async () => {
  const { store, modell, finishCall, call, zusammenfassungInZeile } = await aufbau();
  modell.beimAufruf = async (alt, parsed) => {
    await zusammenfassungInZeile(parsed.summary);
    for (const text of parsed.actionItems) await store.addActionItem(alt.id, text, "todo");
  };
  await finishCall(call);
  assert.equal(modell.aufrufe, 1, "die Zusammenfassung in der Zeile ersetzt den zweiten Modellaufruf");
  assert.deepEqual((await aufgabenTexte(store, call.id)).sort(), [...AUFGABEN].sort());
  assert.equal((await meldungen(store, call.id)).length, 1);
});

test("Hat der Speicherstand schon eine Zusammenfassung, ruft der Abschluss das Modell nicht auf und liefert sie samt Aufgaben", async () => {
  const { store, modell, ohneUrteil, call, zusammenfassungInZeile } = await aufbau();
  for (const text of AUFGABEN) await store.addActionItem(call.id, text, "todo");
  await zusammenfassungInZeile("Schon im Speicher");
  await ohneUrteil(call);
  assert.equal(modell.aufrufe, 0, "steht die Zusammenfassung in der Zeile, ruft der Abschluss das Modell nicht");
  const [meldung] = await meldungen(store, call.id);
  assert.match(meldung.body, /Schon im Speicher/);
  assert.deepEqual((await aufgabenTexte(store, call.id)).sort(), [...AUFGABEN].sort());
});

test("Fehlt der Datensatz im Speicherstand, zaehlt die Zusammenfassung am gehaltenen Objekt", async () => {
  const { store, modell, ohneUrteil, call } = await aufbau();
  call.summary = "Am Objekt";
  modell.beimAufruf = () => {};
  await ohneUrteil(call);
  assert.equal(modell.aufrufe, 0);
  assert.match((await meldungen(store, call.id))[0].body, /Am Objekt/);
});

test("Fehlt der Datensatz und das Objekt hat keine Zusammenfassung, gibt es genau einen Modellaufruf im Abschluss", async () => {
  const { modell, ohneUrteil, call } = await aufbau();
  await ohneUrteil(call);
  assert.equal(modell.aufrufe, 1);
});

test("Ist die Zeile beim Abschluss nicht lesbar, ruft er das Modell nicht auf, protokolliert [summary] und markiert den Posteingang", async (t) => {
  const markiert = [];
  const protokoll = [];
  t.mock.method(console, "error", (...teile) => protokoll.push(teile.join(" ")));
  const { store, modell, ohneUrteil, call, zusammenfassungInZeile } = await aufbau((pgSpeicher) => {
    const speicher = Object.create(pgSpeicher);
    speicher.leseCallUngebunden = async () => {
      throw new Error("Zeile nicht lesbar");
    };
    speicher.markInboxEntry = async (callId, wuerdig) => {
      markiert.push(callId);
      return pgSpeicher.markInboxEntry(callId, wuerdig);
    };
    return speicher;
  });
  await zusammenfassungInZeile("Schon im Speicher");
  await ohneUrteil(call);
  assert.equal(modell.aufrufe, 0, "ein Lesefehler beim Abschluss fuehrt nie zu einem Modellaufruf");
  assert.equal((await meldungen(store, call.id)).length, 0);
  assert.equal(protokoll.filter((zeile) => zeile.startsWith("[summary]")).length, 1);
  assert.deepEqual(markiert, [call.id]);
});
