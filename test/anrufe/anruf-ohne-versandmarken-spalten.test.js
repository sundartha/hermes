import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import { starteHermesImTestprozess } from "../abrechnung/server-mit-testdatenbank.js";
import { OWNER_TEST_NUMBER } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const ANRUFER = "+4915112346630";
const SID = "v3:6630-h1-ohne-spalten";
const HTTP_OK = 200;
const ENTFERNTE_SPALTEN = ["summary_sms_sent_at", "summary_mail_sent_at", "not_placed_mail_sent_at"];

const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "" });
const { makePgStore } = await import("../pg-helpers.js");
const { makeReadRoutes } = await import("../../src/anrufe/routen/api-read.ts");

const alsKunde = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function zeileMitSid(db) {
  for (const { id } of (await db.query("SELECT id FROM tenant")).rows) {
    await alsKunde(db, id);
    const { rows } = await db.query("SELECT id, tenant_id FROM call WHERE twilio_sid = $1", [SID]);
    if (rows.length > 0) return rows[0];
  }
  return null;
}

async function leseAnruf(db, zeile) {
  const store = makePgStore({ withClient: (fn) => fn({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }) }, { prepareSchema: async () => {} });
  await store.init();
  const kunde = zeile.tenant_id;
  const app = express();
  app.use(
    makeReadRoutes({
      store,
      config: {},
      audit: () => {},
      tenant: { requestTenant: () => kunde, requireTenant: () => kunde, tenantOwnsCall: (call, tenantId) => call.tenantId === tenantId },
    }),
  );
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  try {
    const antwort = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/calls/${zeile.id}`);
    return { status: antwort.status, koerper: await antwort.json() };
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test("Anruf ohne Versandmarken-Spalten: ein ueber /voice/incoming angenommener Anruf wird gespeichert und GET /api/calls/:id antwortet 200", async () => {
  const { db } = laufendesHermes();
  for (const spalte of ENTFERNTE_SPALTEN) await db.exec(`ALTER TABLE call DROP COLUMN IF EXISTS ${spalte}`);
  const antwort = await laufendesHermes().anfrage("/voice/incoming", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ CallSid: SID, From: ANRUFER, To: OWNER_TEST_NUMBER.e164 }).toString(),
  });
  assert.equal(antwort.status, HTTP_OK);
  assert.doesNotMatch(await antwort.text(), /technisches Problem/);
  const zeile = await zeileMitSid(db);
  assert.ok(zeile, "Anrufzeile fehlt");
  const gelesen = await leseAnruf(db, zeile);
  assert.equal(gelesen.status, HTTP_OK);
  assert.equal(gelesen.koerper.id, zeile.id);
});
