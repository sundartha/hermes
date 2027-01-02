import { test } from "node:test";
import assert from "node:assert/strict";

import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";
import { setzeFrist } from "./frist-setzen.js";
import { oeffneSpeicherAn } from "./speicher-oeffnen.js";

const MANDANT = "t_fup_a";
const LEASE_MS = 60_000;
const ANFRAGE = { art: "uebergabe", limitJeMandant: 10, leaseMs: LEASE_MS };

Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const { testdatenbankAlsRolleOhneSuperuser } = await import("../pg-helpers.js");
const { poolAufTestdatenbank } = await import("../abrechnung/server-mit-testdatenbank.js");
const db = await testdatenbankAlsRolleOhneSuperuser();
poolAufTestdatenbank(db);
const speicher = await import("../../src/store/eingang.ts").then(oeffneSpeicherAn);

const kontext = (tenantId) => db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);

const versucheUndFrist = async (id) => {
  const { rows } = await db.query("SELECT faellig_um, versuche::int AS versuche FROM anruf_frist WHERE call_id = $1 AND art = 'uebergabe'", [id]);
  return { faelligAt: rows[0].faellig_um.toISOString(), versuche: rows[0].versuche };
};

test("Uebergabe-Frist schreiben: setzt die Frist eines aktiven Anrufs auf genau den Zeitpunkt und die Versuche zurueck", async () => {
  await kontext(MANDANT);
  await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [MANDANT]);
  await db.query(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at)
     VALUES ('us_aktiv', $1, 'tok_us', 'inbound', 'active', now()::text)`,
    [MANDANT],
  );
  await setzeFrist((text, werte) => db.query(text, werte), { callId: "us_aktiv", art: "uebergabe", inZeit: "-1 minute" });
  await speicher.faelligeFristen(ANFRAGE);
  await kontext(MANDANT);
  assert.equal((await versucheUndFrist("us_aktiv")).versuche, 1);
  const faelligAt = "2020-05-06T07:08:09.000Z";
  await speicher.setzeUebergabeFrist({ callId: "us_aktiv", tenantId: MANDANT, faelligAt });
  await kontext(MANDANT);
  assert.deepEqual(await versucheUndFrist("us_aktiv"), { faelligAt, versuche: 0 });
});
