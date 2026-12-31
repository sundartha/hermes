import { test } from "node:test";
import assert from "node:assert/strict";

import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";
import { setzeFrist } from "./frist-setzen.js";
import { oeffneSpeicherAn } from "./speicher-oeffnen.js";

const A = "t_fg_a";
const B = "t_fg_b";
const LEASE_MS = 60_000;
const ANFRAGE = { art: "geld", limitJeMandant: 10, leaseMs: LEASE_MS };

Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const { testdatenbankAlsRolleOhneSuperuser } = await import("../pg-helpers.js");
const { poolAufTestdatenbank } = await import("../abrechnung/server-mit-testdatenbank.js");
const db = await testdatenbankAlsRolleOhneSuperuser();
poolAufTestdatenbank(db);
const speicher = await import("../../src/store/eingang.js").then(oeffneSpeicherAn);

const sql = (text, werte) => db.query(text, werte);
const kontext = (tenantId) => db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);

for (const id of [A, B]) {
  await kontext(id);
  await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [id]);
}

async function anruf(tenantId, id, { status = "active", geld = null, hoechstdauerLease = null } = {}) {
  await kontext(tenantId);
  await db.query(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at)
     VALUES ($1, $2, $3, 'inbound', 'active', now()::text)`,
    [id, tenantId, `tok_${id}`],
  );
  if (geld !== null) await setzeFrist(sql, { callId: id, art: "geld", inZeit: geld });
  if (hoechstdauerLease !== null) await setzeFrist(sql, { callId: id, art: "hoechstdauer", inZeit: "1 hour", leaseInZeit: hoechstdauerLease });
  if (status !== "active") await db.query("UPDATE call SET status = $2 WHERE id = $1", [id, status]);
}

const fristVon = async (tenantId, id) => {
  await kontext(tenantId);
  const { rows } = await db.query("SELECT faellig_um AS f FROM anruf_frist WHERE call_id = $1 AND art = 'geld'", [id]);
  return rows[0]?.f ?? null;
};

const ids = (treffer) => treffer.map((eintrag) => eintrag.callId);

test("Geld-Frist: eine Hoechstdauer-Lease sperrt die Geld-Frist nicht", async () => {
  await anruf(A, "g_fremde_lease", { geld: "-1 minute", hoechstdauerLease: "1 hour" });
  assert.ok(ids(await speicher.faelligeFristen(ANFRAGE)).includes("g_fremde_lease"));
});

test("Geld-Frist schreiben: ein beendeter Anruf und der Anruf eines anderen Mandanten bleiben unveraendert", async () => {
  await anruf(A, "gs_beendet", { status: "completed" });
  await anruf(B, "gs_fremd");
  const faelligAt = "2031-05-06T07:08:09.000Z";
  await speicher.setzeGeldFrist({ callId: "gs_beendet", tenantId: A, faelligAt });
  await speicher.setzeGeldFrist({ callId: "gs_fremd", tenantId: A, faelligAt });
  assert.equal(await fristVon(A, "gs_beendet"), null);
  assert.equal(await fristVon(B, "gs_fremd"), null);
});
