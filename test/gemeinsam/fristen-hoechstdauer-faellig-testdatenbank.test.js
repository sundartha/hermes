import { test } from "node:test";
import assert from "node:assert/strict";

import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";
import { oeffneSpeicherAn } from "./speicher-oeffnen.js";

const MANDANT = "t_fhd_a";
const LEASE_MS = 60_000;
const ANFRAGE = { art: "hoechstdauer", limitJeMandant: 50, leaseMs: LEASE_MS };

Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const { testdatenbankAlsRolleOhneSuperuser } = await import("../pg-helpers.js");
const { poolAufTestdatenbank } = await import("../abrechnung/server-mit-testdatenbank.js");
const db = await testdatenbankAlsRolleOhneSuperuser();
poolAufTestdatenbank(db);
const speicher = await import("../../src/store/eingang.ts").then(oeffneSpeicherAn);

const kontext = (tenantId) => db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);

await kontext(MANDANT);
await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [MANDANT]);

test("Hoechstdauer-Frist: gespeicherte Hoechstdauer 0 gilt wie keine, nach 130 s nicht faellig", async () => {
  await kontext(MANDANT);
  await db.query(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, max_duration_s)
     VALUES ('hd_null_sekunden', $1, 'tok_hd', 'outbound', 'active', now()::text, (now() - interval '130 seconds')::text, 0)`,
    [MANDANT],
  );
  await kontext("");
  const treffer = await speicher.faelligeFristen(ANFRAGE);
  assert.deepEqual(treffer.map((eintrag) => eintrag.callId), [], "max_duration_s 0 muss wie 7200 s gelten");
});
