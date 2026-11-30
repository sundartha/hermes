import assert from "node:assert/strict";
import { test } from "node:test";

import { seedCall, seedState, tempDataDir } from "../helpers.js";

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
