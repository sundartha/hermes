import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-sip-abgelehnt-"));
process.env.DATA_DIR = dataDir;
await import("../../src/config.ts");
const jsonStore = await import("../../src/store.js");
const { BOOTSTRAP_TENANT_ID } = await import("../../src/begriffe/mandant.ts");

const STORE_DATEI = path.join(dataDir, "store.json");
const GUELTIGE_KENNUNG = "otb_6759jsonabgelehnt0000000000";

test("6759 K1: eine abgelehnte SIP-Kennung schreibt im JSON-Speicher nichts auf die Platte", (t) => {
  t.mock.method(console, "error", () => {});
  const call = jsonStore.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  fs.rmSync(STORE_DATEI);
  jsonStore.recordSipCallId(call.id, "SCL_keine_otb_kennung");
  assert.equal(fs.existsSync(STORE_DATEI), false);
  assert.equal(jsonStore.getCall(call.id).sipCallId, null);
});

test("6759 K1: eine gueltige SIP-Kennung schreibt im JSON-Speicher auf die Platte", () => {
  const call = jsonStore.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  fs.rmSync(STORE_DATEI);
  jsonStore.recordSipCallId(call.id, GUELTIGE_KENNUNG);
  const gespeichert = JSON.parse(fs.readFileSync(STORE_DATEI, "utf8"));
  const zeile = gespeichert.calls.find((eintrag) => eintrag.id === call.id);
  assert.equal(zeile.sipCallId, GUELTIGE_KENNUNG);
});

for (const schreibe of ["recordCallControlId", "recordElCallControlId"]) {
  test(`6759 K1: ${schreibe} schreibt im JSON-Speicher nur beim ersten Wert auf die Platte`, () => {
    const call = jsonStore.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
    jsonStore[schreibe](call.id, "cc_erster");
    fs.rmSync(STORE_DATEI);
    jsonStore[schreibe](call.id, "cc_zweiter");
    assert.equal(fs.existsSync(STORE_DATEI), false);
  });
}
