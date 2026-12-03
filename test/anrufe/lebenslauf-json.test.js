import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { seedCall, seedState } from "../helpers.js";

let store;

before(async () => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-lebenslauf-json-"));
  await import("../../src/config.ts");
  store = await import("../../src/store.js");
  fs.writeFileSync(
    path.join(process.env.DATA_DIR, "store.json"),
    JSON.stringify(seedState({ calls: [seedCall({ id: "call_lebenslauf_json" })] })),
  );
});

test("LEBENSLAUF-12: endCallRecord ohne Status beendet den Anruf im JSON-Speicher mit completed", async () => {
  const ergebnis = await store.endCallRecord("call_lebenslauf_json");
  assert.equal(ergebnis.status, "completed");
  assert.equal(store.getCall("call_lebenslauf_json").status, "completed");
});

const BEWERTUNG = { objectiveAchieved: true, result: { outcome: "Termin vereinbart.", commitments: ["Termin bestaetigt"] } };
const DATEI = () => path.join(process.env.DATA_DIR, "store.json");
const aufDerPlatte = (id) => JSON.parse(fs.readFileSync(DATEI(), "utf8")).calls.find((c) => c.id === id);

test("AB-J1: recordCallAssessment liefert den Anruf und sichert Ziel und Ergebnis in der Datei", () => {
  const zurueck = store.recordCallAssessment("call_lebenslauf_json", BEWERTUNG);
  assert.equal(zurueck.id, "call_lebenslauf_json");
  assert.equal(zurueck.objectiveAchieved, true);
  assert.deepEqual(zurueck.result, BEWERTUNG.result);
  assert.equal(aufDerPlatte("call_lebenslauf_json").objectiveAchieved, true);
  assert.deepEqual(aufDerPlatte("call_lebenslauf_json").result, BEWERTUNG.result);
});

test("AB-J2: recordCallAssessment mit unbekannter Kennung liefert null und speichert nichts", () => {
  fs.rmSync(DATEI());
  assert.equal(store.recordCallAssessment("call_gibt_es_nicht", BEWERTUNG), null);
  assert.equal(fs.existsSync(DATEI()), false);
  store.recordCallAssessment("call_lebenslauf_json", BEWERTUNG);
  assert.equal(fs.existsSync(DATEI()), true);
});
