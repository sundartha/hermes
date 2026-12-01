import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { BASE_ENV, tempDataDir } from "../helpers.js";

const MANDANT = "t_bewertung_json";
const DATEN = tempDataDir();

Object.assign(process.env, BASE_ENV, { DATA_DIR: DATEN, STORE_BACKEND: "json" });

const store = await import("../../src/store.js");
await store.oeffneSpeicher();

const BEWERTUNG = { objectiveAchieved: true, result: { outcome: "Termin vereinbart.", commitments: ["Termin bestaetigt"] } };

const gespeichert = (callId) => JSON.parse(fs.readFileSync(path.join(DATEN, "store.json"), "utf8")).calls.find((c) => c.id === callId);

test("AB-J1: die Anrufbewertung steht im Rueckgabewert und danach in der gespeicherten Datei", () => {
  const call = store.createCall({ direction: "outbound", from: "+4930555000411", to: "+4915112349411", goal: "Test", tenantId: MANDANT, provider: "telnyx" });
  const zurueck = store.recordCallAssessment(call.id, BEWERTUNG);
  assert.equal(zurueck.id, call.id);
  assert.equal(zurueck.objectiveAchieved, true);
  assert.deepEqual(zurueck.result, BEWERTUNG.result);
  const aufDerPlatte = gespeichert(call.id);
  assert.equal(aufDerPlatte.objectiveAchieved, true);
  assert.deepEqual(aufDerPlatte.result, BEWERTUNG.result);
});

test("AB-J2: eine unbekannte Anrufkennung liefert null und aendert keinen Anruf", () => {
  const call = store.createCall({ direction: "outbound", from: "+4930555000412", to: "+4915112349412", goal: "Test", tenantId: MANDANT, provider: "telnyx" });
  fs.rmSync(path.join(DATEN, "store.json"));
  assert.equal(store.recordCallAssessment("call_gibt_es_nicht", BEWERTUNG), null);
  assert.equal(fs.existsSync(path.join(DATEN, "store.json")), false);
  store.recordCallAssessment(call.id, BEWERTUNG);
  assert.equal(fs.existsSync(path.join(DATEN, "store.json")), true);
});
