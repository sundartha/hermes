import { test } from "node:test";
import assert from "node:assert/strict";

import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";
import { setzeFrist } from "./frist-setzen.js";
import { oeffneSpeicherAn } from "./speicher-oeffnen.js";

const A = "t_vf_a";
const LEASE_MS = 60_000;
const VERGANGEN = "2020-01-01T00:00:00.000Z";
const ANFRAGE = { art: "vorspann", limitJeMandant: 10, leaseMs: LEASE_MS };

Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const { liesUeberAlleKunden, testdatenbankAlsRolleOhneSuperuser } = await import("../pg-helpers.js");
const { poolAufTestdatenbank } = await import("../abrechnung/server-mit-testdatenbank.js");
const db = await testdatenbankAlsRolleOhneSuperuser();
poolAufTestdatenbank(db);
const speicher = await import("../../src/store/eingang.js").then(oeffneSpeicherAn);

const kontext = (tenantId) => db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);

await kontext(A);
await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [A]);

async function zeileAnlegen(tenantId, callId, fristen = {}) {
  await kontext(tenantId);
  await db.query(
    `INSERT INTO vorspann_zustand (call_id, tenant_id, token, text, expires_at)
     VALUES ($1, $2, 'tok', 'satz', now() + interval '1 hour')`,
    [callId, tenantId],
  );
  for (const [art, inZeit] of Object.entries(fristen)) await setzeFrist((text, werte) => db.query(text, werte), { callId, art, inZeit });
}

const alleKunden = { withClient: (arbeit) => arbeit(db) };

async function fristen(callId) {
  const rows = await liesUeberAlleKunden(
    alleKunden,
    `SELECT art, faellig_um, versuche::int AS versuche,
       lease_bis > now() + interval '50 seconds' AND lease_bis < now() + interval '70 seconds' AS lease_etwa_eine_minute
     FROM anruf_frist WHERE call_id = $1`,
    { werte: [callId] },
  );
  return Object.fromEntries(rows.map(({ art, ...frist }) => [art, frist]));
}

const kurz = (treffer) => treffer.map((eintrag) => `${eintrag.callId}:${eintrag.frist}`).sort();

test("Vorspann-Fristen: die zweite Instanz bekommt eine geleaste Frist nicht, nur die geholte Frist zaehlt einen Versuch, nach Lease-Ablauf kommt sie wieder", async () => {
  await zeileAnlegen(A, "v_lease", { klingel: "-1 minute", wiedergabe: "-1 minute" });
  assert.deepEqual(kurz(await speicher.faelligeFristen(ANFRAGE)).filter((s) => s.startsWith("v_lease")), ["v_lease:klingel", "v_lease:wiedergabe"]);
  assert.deepEqual(kurz(await speicher.faelligeFristen(ANFRAGE)).filter((s) => s.startsWith("v_lease")), []);
  const nach = await fristen("v_lease");
  assert.deepEqual(Object.keys(nach).sort(), ["klingel", "wiedergabe"]);
  assert.equal(nach.klingel.versuche, 1);
  assert.equal(nach.wiedergabe.versuche, 1);
  assert.equal(nach.wiedergabe.lease_etwa_eine_minute, true);
  await db.query("UPDATE anruf_frist SET lease_bis = now() - interval '1 second' WHERE call_id = 'v_lease' AND art = 'wiedergabe'");
  assert.deepEqual(kurz(await speicher.faelligeFristen(ANFRAGE)).filter((s) => s.startsWith("v_lease")), ["v_lease:wiedergabe"]);
  assert.equal((await fristen("v_lease")).wiedergabe.versuche, 2);
});

test("Vorspann-Fristen: setze stellt die Frist und setzt den Zaehler zurueck, leere macht sie nie wieder faellig, andere Fristen bleiben", async () => {
  await zeileAnlegen(A, "v_setze", { klingel: "-1 minute", elBein: "-1 minute" });
  await speicher.faelligeFristen(ANFRAGE);
  assert.equal((await fristen("v_setze")).klingel.versuche, 1);
  await speicher.setzeVorspannFrist({ tenantId: A, callId: "v_setze", frist: "klingel", faelligAt: VERGANGEN });
  const { klingel } = await fristen("v_setze");
  assert.equal(klingel.versuche, 0);
  assert.equal(klingel.faellig_um.toISOString(), VERGANGEN);
  await speicher.leereVorspannFrist({ tenantId: A, callId: "v_setze", frist: "klingel" });
  assert.deepEqual(Object.keys(await fristen("v_setze")), ["elBein"]);
  await db.query("UPDATE anruf_frist SET lease_bis = NULL WHERE call_id = 'v_setze'");
  assert.deepEqual(kurz(await speicher.faelligeFristen(ANFRAGE)).filter((s) => s.startsWith("v_setze")), ["v_setze:elBein"]);
});

test("Vorspann-Fristen: ein Lesefehler wirft statt eine leere Liste zu liefern", async (t) => {
  await db.query("ALTER TABLE anruf_frist RENAME COLUMN faellig_um TO faellig_kaputt");
  t.after(() => db.query("ALTER TABLE anruf_frist RENAME COLUMN faellig_kaputt TO faellig_um"));
  await assert.rejects(speicher.faelligeFristen(ANFRAGE));
});
