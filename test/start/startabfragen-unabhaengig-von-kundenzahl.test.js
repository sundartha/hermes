import assert from "node:assert/strict";
import { test } from "node:test";

import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";

Object.assign(process.env, pgSpeicherUmgebung("postgres://startabfragen.invalid/hermes"));
const { neueHermesDatenbank } = await import("../pg-helpers.js");
const { poolAufPglite } = await import("../abrechnung/server-mit-testdatenbank.js");
const { healBootstrapStore } = await import("../../src/boot.js");
const { config } = await import("../../src/config.ts");

const WENIGE_KUNDEN = 10;
const VIELE_KUNDEN = 500;
const KUNDEN_SQL = `
  INSERT INTO tenant (id, status) SELECT 't_start_' || n, 'active' FROM generate_series(1, KUNDENZAHL) n;
  INSERT INTO number (id, tenant_id, e164, provider, status, country)
    SELECT 'num_start_' || n, 't_start_' || n, '+1500' || (5550000 + n), 'telnyx', 'active', 'US' FROM generate_series(1, KUNDENZAHL) n;
  INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, ended_at)
    SELECT 'call_start_' || n, 't_start_' || n, 'tok_start_' || n, 'inbound', 'completed', now()::text, now()::text FROM generate_series(1, KUNDENZAHL) n;`;

async function abfragenBeimStart(kundenzahl, storeModul) {
  const db = await neueHermesDatenbank();
  await db.exec(KUNDEN_SQL.replaceAll("KUNDENZAHL", String(kundenzahl)));
  let abfragen = 0;
  poolAufPglite({
    query: (text, werte) => {
      abfragen += 1;
      return db.query(text, werte);
    },
    exec: (sql) => {
      abfragen += 1;
      return db.exec(sql);
    },
  });
  const store = await storeModul().then(oeffneSpeicherAn);
  const entscheidung = await healBootstrapStore({ config, store, messaging: null });
  assert.equal(entscheidung, "not_needed", "Ausgangslage: es gibt aktive Nummern, der Start legt keine an");
  return abfragen;
}

test("Hermes stellt beim Start mit 500 Kunden genau so viele Datenbankabfragen wie mit 10 Kunden", async () => {
  const wenige = await abfragenBeimStart(WENIGE_KUNDEN, () => import("../../src/store.js?wenige-kunden"));
  const viele = await abfragenBeimStart(VIELE_KUNDEN, () => import("../../src/store.js?viele-kunden"));

  assert.ok(wenige > 0, "Ausgangslage: die Abfragen des Starts werden gezaehlt");
  assert.equal(viele, wenige, `Abfragen beim Start: ${wenige} bei ${WENIGE_KUNDEN} Kunden, ${viele} bei ${VIELE_KUNDEN} Kunden`);
});
