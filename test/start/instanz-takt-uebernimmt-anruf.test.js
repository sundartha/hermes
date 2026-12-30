import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { BASE_ENV } from "../helpers.js";
import { aufraeumenVormerken, vorlage } from "../testdatenbank.js";
import { poolAufTestdatenbank, serverImportieren } from "../abrechnung/server-mit-testdatenbank.js";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { testdatenbankAenderungen } from "../gemeinsam/testdatenbank-instanz.js";

const ZEITGRENZE_MS = 120_000;
const TAKT_MS = 10_000;
const TOTER = "tot-host:00000000-0000-4000-8000-0000000000f2";

Object.assign(process.env, BASE_ENV, {
  ...pgSpeicherUmgebung("postgres://instanz-zahl-attrappe.invalid/hermes"),
  SESSION_SECRET: "instanz-zahl-signierwert",
});
let store = null;
const db = await aufraeumenVormerken(() => store)(await vorlage("leer", async () => {}, []));
await db.exec(`CREATE ROLE instanz_zahl_app NOSUPERUSER NOBYPASSRLS CREATEROLE;
  GRANT CREATE, USAGE ON SCHEMA public TO instanz_zahl_app;
  SET ROLE instanz_zahl_app;`);
poolAufTestdatenbank(db);
globalThis.fetch = async (url) => {
  throw new Error(`Testaufbau: Zugriff nach außen gesperrt (${String(url)})`);
};
store = await import("../../src/store/eingang.js");
const { legeMandantAn, legeNummernAn, warteBis } = await import("../pg-helpers.js");
await store.oeffneSpeicher();
await db.transaction(async (transaktion) => {
  await legeMandantAn(transaktion, "t_instanz_zahl", { kycLevel: "card", ownerName: "Instanz Zahl" });
  await transaktion.query("SELECT set_config('app.current_tenant', '', false)");
});
await db.transaction((transaktion) =>
  legeNummernAn(transaktion, { numbers: [{ id: "num_instanz_zahl", tenantId: "t_instanz_zahl", e164: "+4915799990041", provider: "telnyx", status: "active" }] }),
);
mock.timers.enable({ apis: ["setInterval"] });
const server = await serverImportieren();

const KUNDE = "t_instanz_zahl";

async function imKundenkontext(sql, werte) {
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [KUNDE]);
  return db.query(sql, werte);
}

async function besitzerVon(callId) {
  const { rows } = await imKundenkontext("SELECT instanz FROM call WHERE id = $1", [callId]);
  return rows[0].instanz;
}

test("Nach dem Start übernimmt Hermes den laufenden Anruf eines ausgefallenen Servers", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  await imKundenkontext(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, max_duration_s, instanz)
     VALUES ('call_instanz_zahl', 't_instanz_zahl', 'token', 'outbound', 'active', now()::text, 3600, $1)`,
    [TOTER],
  );
  mock.timers.tick(TAKT_MS);
  await warteBis(t, { quellen: [testdatenbankAenderungen] }, async () => (await besitzerVon("call_instanz_zahl")) !== TOTER);
  assert.notEqual(await besitzerVon("call_instanz_zahl"), TOTER);
});
