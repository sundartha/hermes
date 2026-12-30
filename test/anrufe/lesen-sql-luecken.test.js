import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { stoereDatenbank, sucheUeberAlleKunden } from "../gemeinsam/datenbank-stoerung.js";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_luecke_kunde";

const runnerFuer = (db) => ({
  withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
});

async function neueInstanz(db) {
  const store = makePgStore(runnerFuer(db));
  await store.init();
  return store;
}

async function mitKunde(db) {
  await neueInstanz(db);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  return neueInstanz(db);
}

test("lesen-sql-luecken: ein Lesefehler wird mit dem Meldungstext des Lesewegs geloggt", async (t) => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const a = await mitKunde(db);
  const b = await neueInstanz(db);
  const call = a.createCall({ direction: "outbound", from: "+4930555000300", to: "+4915112349944", goal: "Test", tenantId: KUNDE });
  await a.persistCall(call.id);
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), sucheUeberAlleKunden("call"));
  const fehlerlog = mock.method(console, "error", () => {});
  await assert.rejects(b.leseCall(call.id), { message: stoerung.meldung });
  fehlerlog.mock.restore();
  await stoerung.beheben();
  const { calls } = fehlerlog.mock;
  const [meldung] = calls[0].arguments;
  assert.match(meldung, /^\[pg\] leseCall fehlgeschlagen:$/);
});

