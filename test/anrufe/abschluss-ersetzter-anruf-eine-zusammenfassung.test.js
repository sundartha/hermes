import assert from "node:assert/strict";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { makeCallFinish } from "../../src/anrufe/eingang.ts";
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
  const { finishCall } = abschluss;
  const angelegt = store.createCall({ direction: "outbound", from: "+15005550006", to: "+4915112345678", tenantId: BOOTSTRAP_TENANT_ID });
  await store.persistCall(angelegt.id);
  const costProfile = KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI;
  await db.query(ZEILE_BEENDEN_SQL, [angelegt.id, "de", BEENDET, costProfile]);
  for (const { role, text, at } of GESPRAECH) {
    await db.query(GESPRAECH_EINTRAGEN_SQL, [angelegt.id, BOOTSTRAP_TENANT_ID, role, text, at]);
  }
  const call = { ...angelegt, language: "de", status: "completed", transcript: GESPRAECH, costProfile };
  const zusammenfassungInZeile = (summary) => db.query(ZUSAMMENFASSUNG_SETZEN_SQL, [call.id, summary]);
  return { store, modell, finishCall, call, zusammenfassungInZeile };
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

test("#8555: Ist die Zusammenfassung schon endgueltig gespeichert (Transkript geschlossen), ruft der Abschluss das Modell nicht auf und meldet sie nicht ein zweites Mal; die Aufgaben bleiben", async () => {
  const { store, modell, finishCall, call } = await aufbau();
  await store.zusammenfassungAbschliessen(call.id, { summary: "Schon im Speicher", objectiveAchieved: true, result: null, actionItems: AUFGABEN });
  await finishCall(call);
  assert.equal(modell.aufrufe, 0, "ist die Zusammenfassung endgueltig gespeichert, ruft der Abschluss das Modell nicht");
  assert.deepEqual(
    await meldungen(store, call.id),
    [],
    "wer die Zusammenfassung endgueltig gespeichert hat (etwa der Minutenlauf), hat sie schon gemeldet; der spaete Abschluss meldet sie nicht noch einmal",
  );
  assert.deepEqual((await aufgabenTexte(store, call.id)).sort(), [...AUFGABEN].sort());
});

test("#8555 K4.3: steht in der Zeile nur eine vorlaeufige Zusammenfassung (Transkript offen), fasst der Abschluss selbst zusammen und meldet nicht die vorlaeufige", async () => {
  const { store, modell, finishCall, call, zusammenfassungInZeile } = await aufbau();
  await zusammenfassungInZeile("Vorlaeufige Kurzfassung");
  await finishCall(call);
  assert.equal(modell.aufrufe, 1, "eine Zusammenfassung ohne geschlossenes Transkript ist nicht fertig");
  const texte = (await meldungen(store, call.id)).map((meldung) => meldung.body);
  assert.equal(texte.length, 1);
  assert.match(texte[0], /Termin vereinbart/);
  assert.doesNotMatch(texte[0], /Vorlaeufige Kurzfassung/);
});

test("#8555 K4.3: eine Zusammenfassung am gehaltenen Objekt ohne geschlossenes Transkript zaehlt nicht als fertig", async () => {
  const { store, modell, finishCall, call } = await aufbau();
  call.summary = "Am Objekt";
  await finishCall(call);
  assert.equal(modell.aufrufe, 1);
  const texte = (await meldungen(store, call.id)).map((meldung) => meldung.body);
  assert.equal(texte.length, 1);
  assert.doesNotMatch(texte[0], /Am Objekt/);
});

test("Fehlt der Datensatz und das Objekt hat keine Zusammenfassung, gibt es genau einen Modellaufruf im Abschluss", async () => {
  const { modell, finishCall, call } = await aufbau();
  await finishCall(call);
  assert.equal(modell.aufrufe, 1);
});

test("Ist die Zeile beim Abschluss nicht lesbar, ruft er das Modell nicht auf, protokolliert [summary] und markiert den Posteingang", async (t) => {
  const markiert = [];
  const protokoll = [];
  t.mock.method(console, "error", (...teile) => protokoll.push(teile.join(" ")));
  const { store, modell, finishCall, call, zusammenfassungInZeile } = await aufbau((pgSpeicher) => {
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
  await finishCall(call);
  assert.equal(modell.aufrufe, 0, "ein Lesefehler beim Abschluss fuehrt nie zu einem Modellaufruf");
  assert.equal((await meldungen(store, call.id)).length, 0);
  assert.equal(protokoll.filter((zeile) => zeile.startsWith("[summary]")).length, 1);
  assert.deepEqual(markiert, [call.id]);
});
