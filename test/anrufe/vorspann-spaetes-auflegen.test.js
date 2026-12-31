import assert from "node:assert/strict";
import test from "node:test";

import { postgresVorhanden } from "./hermes-mit-postgres.js";
import {
  ABRECHNUNG_SQL,
  ANRUFE_SPERRE_SQL,
  HTTP_OK,
  NUTZUNG_SQL,
  elAuflegen,
  ereignis,
  mitAnbieter,
  platziereUndHebeAb,
} from "./vorspann-zwei-instanzen-hilfen.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_NICHT_ERREICHBAR = 503;
const STAND_SQL = "SELECT status, failure_reason FROM call WHERE id = $1";
const ersteZeile = async (srv, abfrage, callId) => (await srv.sql(abfrage, [callId])).rows[0];
const legtAuf = async (srv, instanz, { callId, kennung }) => (await ereignis(srv.signer, instanz, { callId, art: "call.hangup", kennung })).status;

async function beendeterAnruf(t, srv) {
  const { callId } = await platziereUndHebeAb(t, srv);
  assert.equal(await legtAuf(srv, srv.a, { callId, kennung: "a" }), HTTP_OK);
  await srv.warteBis(t, async () => (await ersteZeile(srv, ABRECHNUNG_SQL, callId)).billed_at !== null);
  await srv.warteBis(t, () => elAuflegen(srv.aufrufe).length === 1);
  const ergebnis = async () => ({ aufgelegt: elAuflegen(srv.aufrufe).length, nutzung: (await srv.sql(NUTZUNG_SQL)).rows, stand: await ersteZeile(srv, STAND_SQL, callId) });
  return { callId, ergebnis, vorher: await ergebnis() };
}

test("Ein spätes zweites Auflegen auf der anderen Instanz legt nicht noch einmal auf, bucht nichts und ändert Status und Grund nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, async (srv) => {
    const { callId, ergebnis, vorher } = await beendeterAnruf(t, srv);
    assert.equal(await legtAuf(srv, srv.b, { callId, kennung: "b" }), HTTP_OK);
    await srv.b.hintergrund.abwarten();
    assert.deepEqual(await ergebnis(), vorher);
  });
});

test("Kann eine Instanz bei einem späten zweiten Auflegen den Anruf nicht lesen, antwortet sie 503 und tut nichts, und die nächste Zustellung bekommt 200", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, async (srv) => {
    const { callId, ergebnis, vorher } = await beendeterAnruf(t, srv);
    await srv.sql("BEGIN");
    try {
      await srv.sql(ANRUFE_SPERRE_SQL);
      assert.equal(await legtAuf(srv, srv.b, { callId, kennung: "b" }), HTTP_NICHT_ERREICHBAR);
    } finally {
      await srv.sql("ROLLBACK");
    }
    assert.equal(await legtAuf(srv, srv.b, { callId, kennung: "c" }), HTTP_OK, "ist der Anruf wieder lesbar, bekommt die naechste Zustellung 200");
    await srv.b.hintergrund.abwarten();
    assert.deepEqual(await ergebnis(), vorher);
  });
});
