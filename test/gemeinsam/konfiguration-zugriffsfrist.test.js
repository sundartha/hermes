import assert from "node:assert/strict";
import { test } from "node:test";

const FRIST_GESETZT_MS = 5000;
const VARIABLE = "WEBHOOK_ZUSTELLUNG_ZUGRIFF_FRIST_MS";

process.env[VARIABLE] = String(FRIST_GESETZT_MS);
const { makePgStore, testdatenbankAlsRolleOhneSuperuser } = await import("../pg-helpers.js");

const WARTEN = "offen";
const ABGEBROCHEN = "frist";

test("Zugriffsfrist der Webhook-Zustellung: ein haengender Anruf-Zugriff bricht genau nach der konfigurierten Frist ab", async (t) => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const haengt = { an: false };
  const runner = {
    withClient: (fn) => (haengt.an ? new Promise(() => {}) : fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) })),
  };
  const store = makePgStore(runner);
  await store.init();
  haengt.an = true;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let zustand = WARTEN;
  const lesen = store.leseCall("call_unbekannt_zugriffsfrist").catch((err) => {
    zustand = err.frist === true ? ABGEBROCHEN : err.message;
  });
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  t.mock.timers.tick(FRIST_GESETZT_MS - 1);
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  assert.equal(zustand, WARTEN);
  t.mock.timers.tick(1);
  await lesen;
  assert.equal(zustand, ABGEBROCHEN);
});
