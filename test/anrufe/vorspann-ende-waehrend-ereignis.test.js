import assert from "node:assert/strict";
import test from "node:test";

import { postgresVorhanden } from "./hermes-mit-postgres.js";
import { HTTP_OK, ZUSTAND_FEHLT, bisWartende, ereignis, istVerarbeitet, mitAnbieter, platziereUndHebeAb, zaehleMarke } from "./vorspann-zwei-instanzen-hilfen.js";

const ZEITGRENZE_MS = 120_000;
const UNBEKANNTE_LEITUNG = "cc_8783_unbekannt";
const ZEILE_LOESCHEN_SQL = "DELETE FROM vorspann_zustand WHERE call_id = $1";
const ZUSTAND_SPERREN_SQL = "LOCK TABLE vorspann_zustand IN ACCESS EXCLUSIVE MODE";
const BEENDEN_SQL = "UPDATE call SET status = 'failed', failure_reason = 'network', ended_at = started_at WHERE id = $1";
const ENDE_SQL = "SELECT status, failure_reason, ended_at = started_at AS ende_gleich FROM call WHERE id = $1";

test("8783: endet der Anruf, waehrend Hermes die Meldung einer unbekannten Leitung noch verarbeitet, wird genau diese Leitung aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, async (srv) => {
    const { callId } = await platziereUndHebeAb(t, srv);
    await srv.warteBis(t, () => istVerarbeitet(srv.b, callId, "abgehoben"));
    await srv.sql(ZEILE_LOESCHEN_SQL, [callId]);
    let antwort;
    await srv.sql("BEGIN");
    try {
      await srv.sql(ZUSTAND_SPERREN_SQL);
      await srv.sql(BEENDEN_SQL, [callId]);
      antwort = ereignis(srv.signer, srv.a, { callId, art: "call.answered", kennung: "spaet", leitung: UNBEKANNTE_LEITUNG });
      await bisWartende(t, { sperren: srv.sperren }, 1);
    } finally {
      await srv.sql("COMMIT");
    }
    assert.equal((await antwort).status, HTTP_OK);
    await srv.warteBis(t, () => istVerarbeitet(srv.a, callId, "abgehoben"));
    assert.deepEqual(srv.aufrufe.auflegen, [`/v2/calls/${UNBEKANNTE_LEITUNG}/actions/hangup`]);
    assert.equal(zaehleMarke([srv.a, srv.b], ZUSTAND_FEHLT), 0);
    assert.deepEqual((await srv.sql(ENDE_SQL, [callId])).rows, [{ status: "failed", failure_reason: "network", ende_gleich: true }]);
  });
});
