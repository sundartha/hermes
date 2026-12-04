import assert from "node:assert/strict";
import { test } from "node:test";

import { vorspannZustand } from "../../src/store.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { nowSeconds } from "../helpers.js";
import { postgresVorhanden } from "./hermes-mit-postgres.js";
import { CALLEE_BEIN, EL_BEIN, HTTP_OK, bisVerarbeitet, bisWartende, mitAnbieter, platziereUndHebeAb } from "./vorspann-zwei-instanzen-hilfen.js";

const ZEITGRENZE_MS = 120_000;
const ZUGRIFFSFRIST_MS = 10_000;
const TTL_MS = 120_000;
const ZEILE_SPERREN_SQL = "SELECT 1 FROM vorspann_zustand WHERE call_id = $1 FOR UPDATE";
const calleeAuflegen = (aufrufe) => aufrufe.auflegen.filter((url) => url.includes(CALLEE_BEIN));

function sende(signer, srv, { callId, art, bein }) {
  const rumpf = JSON.stringify({ data: { id: `evt-${art}-${callId}-${bein}`, event_type: art, payload: { call_control_id: bein, status: "ok" } } });
  const zeitstempel = String(nowSeconds());
  return abrufMitFrist(`${srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "telnyx-signature-ed25519": signer.sign(zeitstempel, rumpf), "telnyx-timestamp": zeitstempel },
    body: rumpf,
  }, { wartezeitMs: ZUGRIFFSFRIST_MS });
}

test("6759 K11: Legt das EL-Bein auf, waehrend der Abbruch beide Beine auflegt, wird der Angerufene genau einmal aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, async ({ a, sql, signer, aufrufe }) => {
    const { callId } = await platziereUndHebeAb({ a, b: a, sql, signer, aufrufe });
    await sql("BEGIN");
    await sql(ZEILE_SPERREN_SQL, [callId]);
    const abbruch = sende(signer, a, { callId, art: "call.playback.ended", bein: CALLEE_BEIN });
    const elAuflegen = sende(signer, a, { callId, art: "call.hangup", bein: EL_BEIN });
    await bisWartende(sql, 2);
    await sql("COMMIT");
    assert.equal((await abbruch).status, HTTP_OK);
    assert.equal((await elAuflegen).status, HTTP_OK);
    await bisVerarbeitet(a, callId, "aufgelegt");
    await bisVerarbeitet(a, callId, "wiedergabe_ende");
    assert.equal(calleeAuflegen(aufrufe).length, 1);
  });
});

test("6759 K11: legeAufgelegtAn meldet nur dem ersten Aufruf je Bein, dass er das Bein eingetragen hat", async () => {
  const ref = { tenantId: "t_anspruch", callId: "call_anspruch" };
  await vorspannZustand.anlegen({ ...ref, token: "tok", text: "Satz", ttlMs: TTL_MS });
  assert.equal(await vorspannZustand.legeAufgelegtAn({ ...ref, bein: "a" }), true);
  assert.equal(await vorspannZustand.legeAufgelegtAn({ ...ref, bein: "a" }), false);
  assert.equal(await vorspannZustand.legeAufgelegtAn({ ...ref, bein: "b" }), true);
  await vorspannZustand.nimmAufgelegtWeg({ ...ref, bein: "a" });
  assert.equal(await vorspannZustand.legeAufgelegtAn({ ...ref, bein: "a" }), true);
  await vorspannZustand.loesche(ref);
  assert.equal(await vorspannZustand.legeAufgelegtAn({ ...ref, bein: "a" }), false);
});

