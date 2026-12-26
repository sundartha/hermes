import assert from "node:assert/strict";
import test from "node:test";

import { postgresVorhanden } from "./hermes-mit-postgres.js";
import {
  ABRECHNUNG_SQL,
  HTTP_OK,
  NUTZUNG_SQL,
  SCHLUESSEL_SPERRE_SQL,
  ZUSTAND_FEHLT,
  elAuflegen,
  ereignis,
  mitAnbieter,
  platziereUndHebeAb,
  zaehleMarke,
} from "./vorspann-zwei-instanzen-hilfen.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_NICHT_ERREICHBAR = 503;
const ersteZeile = async (srv, abfrage, callId) => (await srv.sql(abfrage, [callId])).rows[0];

test("Ein spätes zweites Auflegen auf der anderen Instanz löst weder Rückfall noch zweites Auflegen noch zweite Buchung aus", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, async (srv) => {
    const { callId } = await platziereUndHebeAb(t, srv);
    assert.equal((await ereignis(srv.signer, srv.a, { callId, art: "call.hangup", kennung: "a" })).status, HTTP_OK);
    await srv.warteBis(t, async () => (await ersteZeile(srv, ABRECHNUNG_SQL, callId)).billed_at !== null);
    await srv.warteBis(t, () => elAuflegen(srv.aufrufe).length === 1);
    const nutzungVorher = (await srv.sql(NUTZUNG_SQL)).rows;
    const marke = `[vorspann] verarbeitet ${JSON.stringify({ callId, ereignis: "aufgelegt" })}`;
    assert.equal(zaehleMarke([srv.b], marke), 0);
    assert.equal((await ereignis(srv.signer, srv.b, { callId, art: "call.hangup", kennung: "b" })).status, HTTP_OK);
    await srv.warteBis(t, () => zaehleMarke([srv.b], marke) === 1);
    assert.equal(zaehleMarke([srv.a, srv.b], ZUSTAND_FEHLT), 0);
    assert.equal(elAuflegen(srv.aufrufe).length, 1);
    assert.deepEqual((await srv.sql(NUTZUNG_SQL)).rows, nutzungVorher);
  });
});


test("Ein spätes zweites Auflegen auf einer Instanz, die den Anrufstatus nicht lesen kann, protokolliert den Lesefehler, bekommt 503 und tut nichts", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, async (srv) => {
    const { callId } = await platziereUndHebeAb(t, srv);
    assert.equal((await ereignis(srv.signer, srv.a, { callId, art: "call.hangup", kennung: "a" })).status, HTTP_OK);
    await srv.warteBis(t, async () => (await ersteZeile(srv, ABRECHNUNG_SQL, callId)).billed_at !== null);
    await srv.warteBis(t, () => elAuflegen(srv.aufrufe).length === 1);
    const nutzungVorher = (await srv.sql(NUTZUNG_SQL)).rows;
    const lesefehler = `[vorspann] Anruf lesen fehlgeschlagen (callId=${callId})`;
    await srv.sql("BEGIN");
    try {
      await srv.sql(SCHLUESSEL_SPERRE_SQL);
      assert.equal((await ereignis(srv.signer, srv.b, { callId, art: "call.hangup", kennung: "b" })).status, HTTP_NICHT_ERREICHBAR);
      await srv.warteBis(t, () => zaehleMarke([srv.b], lesefehler) === 1);
    } finally {
      await srv.sql("ROLLBACK");
    }
    assert.equal(zaehleMarke([srv.b], lesefehler), 1, "die Instanz B protokolliert den Lesefehler genau einmal");
    assert.equal((await ereignis(srv.signer, srv.b, { callId, art: "call.hangup", kennung: "c" })).status, HTTP_OK, "ist der Anruf wieder lesbar, bekommt die naechste Zustellung 200");
    assert.equal(zaehleMarke([srv.a, srv.b], ZUSTAND_FEHLT), 0);
    assert.equal(elAuflegen(srv.aufrufe).length, 1);
    assert.deepEqual((await srv.sql(NUTZUNG_SQL)).rows, nutzungVorher);
  });
});

