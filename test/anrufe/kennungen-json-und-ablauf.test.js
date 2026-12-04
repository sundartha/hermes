import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { fehlerausgabeVonAsync } from "../gemeinsam/fehlerausgabe.js";

const OTB_KENNUNG = "otb_12345678";
const FREMDE_KENNUNG = "scl_fremd_1";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-6759-json-"));
process.env.DATA_DIR = dataDir;
const jsonStore = await import("../../src/store.js");
const stateOps = await import("../../src/store/state-ops.js");
const { BOOTSTRAP_TENANT_ID } = await import("../../src/begriffe/mandant.ts");

const neuerAnruf = () => jsonStore.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
const vonDerPlatte = () => JSON.parse(fs.readFileSync(path.join(dataDir, "store.json"), "utf8")).calls;

test("6759 K6: recordCallControlId und recordElCallControlId stehen nach dem Speichern auf der Platte", () => {
  const call = neuerAnruf();
  jsonStore.recordCallControlId(call.id, "cc_6759_k6");
  jsonStore.recordElCallControlId(call.id, "cc_el_6759_k6");
  const gelesen = vonDerPlatte().find((eintrag) => eintrag.id === call.id);
  assert.equal(gelesen.callControlId, "cc_6759_k6");
  assert.equal(gelesen.elCallControlId, "cc_el_6759_k6");
});

test("6759 K6: eine zweite Kennung ueberschreibt die erste auf der Platte nicht", () => {
  const call = neuerAnruf();
  jsonStore.recordCallControlId(call.id, "cc_erste");
  jsonStore.recordCallControlId(call.id, "cc_zweite");
  assert.equal(vonDerPlatte().find((eintrag) => eintrag.id === call.id).callControlId, "cc_erste");
});

test("6759: recordSipCallId verwirft eine Kennung, die keine des Anbieters ist, genau mit changed false und verworfen true", async () => {
  const state = stateOps.makeDefaultState();
  const call = stateOps.createCall(state, { direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  let ergebnis;
  const zeilen = await fehlerausgabeVonAsync(() => {
    ergebnis = stateOps.recordSipCallId(state, call.id, FREMDE_KENNUNG);
  });
  assert.strictEqual(ergebnis.changed, false);
  assert.strictEqual(ergebnis.verworfen, true);
  assert.equal(ergebnis.call.id, call.id);
  assert.equal(zeilen.length, 1);
  assert.ok(zeilen[0].includes("[join-schluessel] verworfen"));
});

test("6759: recordSipCallId nimmt eine Kennung des Anbieters an, verworfen ist dann nicht wahr", () => {
  const state = stateOps.makeDefaultState();
  const call = stateOps.createCall(state, { direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  const ergebnis = stateOps.recordSipCallId(state, call.id, OTB_KENNUNG);
  assert.strictEqual(ergebnis.changed, true);
  assert.ok(!ergebnis.verworfen);
  assert.equal(ergebnis.call.sipCallId, OTB_KENNUNG);
});
