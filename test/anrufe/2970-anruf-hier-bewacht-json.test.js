import assert from "node:assert/strict";
import { test } from "node:test";

import { fehlerausgabeVonAsync } from "../gemeinsam/fehlerausgabe.js";
import { seedCall, seedState, tempDataDir } from "../helpers.js";
import fs from "node:fs";
import path from "node:path";

const ALT = "2020-01-02T03:04:05.000Z";

test("BEWACHT-JSON-1: im JSON-Speicher ist nur ein laufender Anruf bewacht", async () => {
  process.env.DATA_DIR = tempDataDir(
    seedState({
      calls: [
        seedCall({ id: "call_json_laufend", status: "active" }),
        seedCall({ id: "call_json_fertig", status: "completed", endedAt: ALT }),
      ],
    }),
  );
  const store = await import("../../src/store.js");
  assert.equal(store.anrufHierBewacht("call_json_laufend"), true);
  assert.equal(store.anrufHierBewacht("call_json_fertig"), false);
  assert.equal(store.anrufHierBewacht("call_json_unbekannt"), false);
});

test("6579: im JSON-Speicher liefern Schluesselsuche und Listen nur laufende Anrufe", async () => {
  const store = await import("../../src/store.js");
  store.load().calls.push(
    seedCall({ id: "call_json_alter_token", tenantId: "t_json_a", streamToken: "token_gesucht", status: "completed", endedAt: ALT }),
    seedCall({ id: "call_json_anderer_token", tenantId: "t_json_a", streamToken: "token_anders" }),
    seedCall({ id: "call_json_treffer", tenantId: "t_json_b", streamToken: "token_gesucht" }),
  );
  const kennungen = (calls) => calls.map((call) => call.id);
  const nachToken = (wert) => store.attachActiveCall(wert, { schluessel: "streamToken" });
  assert.equal((await nachToken("token_gesucht"))?.id, "call_json_treffer");
  assert.equal(await nachToken("token_unbekannt"), null);
  assert.deepEqual(kennungen(await store.aktiveAnrufeAlle()), ["call_json_laufend", "call_json_anderer_token", "call_json_treffer"]);
  assert.deepEqual(kennungen(await store.activeCallsForSql("t_json_a")), ["call_json_anderer_token"]);
});

test("6579: im JSON-Speicher bekommt ein beendeter Anruf kein zweites Ende", async () => {
  const store = await import("../../src/store.js");
  await store.setCallEndedAt("call_json_fertig", "failed", "2021-06-07T08:09:10.000Z");
  const { status, endedAt } = store.getCall("call_json_fertig");
  assert.deepEqual({ status, endedAt }, { status: "completed", endedAt: ALT });
});

const OTB_KENNUNG = "otb_12345678";
const FREMDE_KENNUNG = "scl_fremd_1";

async function neuerAnrufMitPlatte() {
  const store = await import("../../src/store.js");
  const { BOOTSTRAP_TENANT_ID } = await import("../../src/begriffe/mandant.ts");
  const call = store.createCall({ direction: "outbound", from: "+49", to: "+49", tenantId: BOOTSTRAP_TENANT_ID });
  const platte = () => JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, "store.json"), "utf8"));
  const vonDerPlatte = () => platte().calls.find((eintrag) => eintrag.id === call.id);
  return { store, call, vonDerPlatte };
}

test("6759 K6: recordCallControlId und recordElCallControlId stehen nach dem Speichern auf der Platte", async () => {
  const { store, call, vonDerPlatte } = await neuerAnrufMitPlatte();
  store.recordCallControlId(call.id, "cc_6759_k6");
  store.recordElCallControlId(call.id, "cc_el_6759_k6");
  assert.equal(vonDerPlatte().callControlId, "cc_6759_k6");
  assert.equal(vonDerPlatte().elCallControlId, "cc_el_6759_k6");
});

test("6759 K6: eine zweite Kennung ueberschreibt die erste auf der Platte nicht", async () => {
  const { store, call, vonDerPlatte } = await neuerAnrufMitPlatte();
  store.recordCallControlId(call.id, "cc_erste");
  store.recordCallControlId(call.id, "cc_zweite");
  assert.equal(vonDerPlatte().callControlId, "cc_erste");
});

test("6759: recordSipCallId verwirft im JSON-Speicher eine Kennung, die keine des Anbieters ist, laut und ohne Schreiben", async () => {
  const { store, call, vonDerPlatte } = await neuerAnrufMitPlatte();
  fs.rmSync(path.join(process.env.DATA_DIR, "store.json"));
  const zeilen = await fehlerausgabeVonAsync(() => store.recordSipCallId(call.id, FREMDE_KENNUNG));
  assert.equal(store.getCall(call.id).sipCallId, null);
  assert.equal(fs.existsSync(path.join(process.env.DATA_DIR, "store.json")), false);
  store.save();
  assert.equal(vonDerPlatte().sipCallId, null);
  assert.equal(zeilen.length, 1);
  assert.ok(zeilen[0].includes("[join-schluessel] verworfen"));
  assert.ok(zeilen[0].includes(FREMDE_KENNUNG));
});

test("6759: recordSipCallId schreibt im JSON-Speicher eine Kennung des Anbieters auf die Platte, auch nach einer verworfenen", async () => {
  const { store, call, vonDerPlatte } = await neuerAnrufMitPlatte();
  store.recordSipCallId(call.id, FREMDE_KENNUNG);
  store.recordSipCallId(call.id, OTB_KENNUNG);
  assert.equal(vonDerPlatte().sipCallId, OTB_KENNUNG);
});

const PLATTE_PFAD = () => path.join(process.env.DATA_DIR, "store.json");

for (const [schreiber, feld] of [
  ["recordCallControlId", "callControlId"],
  ["recordElCallControlId", "elCallControlId"],
]) {
  test(`6759: ${schreiber} schreibt im JSON-Speicher nur bei neuer Kennung auf die Platte`, async () => {
    const { store, call, vonDerPlatte } = await neuerAnrufMitPlatte();
    fs.rmSync(PLATTE_PFAD());
    store[schreiber](call.id, "cc_schreib_1");
    assert.equal(fs.existsSync(PLATTE_PFAD()), true);
    assert.equal(vonDerPlatte()[feld], "cc_schreib_1");
    fs.rmSync(PLATTE_PFAD());
    store[schreiber](call.id, "cc_schreib_1");
    assert.equal(fs.existsSync(PLATTE_PFAD()), false);
    store[schreiber](call.id, "cc_schreib_2");
    assert.equal(fs.existsSync(PLATTE_PFAD()), false);
    store[schreiber]("call_unbekannt_6759", "cc_schreib_3");
    assert.equal(fs.existsSync(PLATTE_PFAD()), false);
  });
}
