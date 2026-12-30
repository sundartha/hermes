import { test } from "node:test";
import assert from "node:assert/strict";

import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";
import { setzeFrist } from "./frist-setzen.js";
import { oeffneSpeicherAn } from "./speicher-oeffnen.js";

const A = "t_vf_a";
const B = "t_vf_b";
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

for (const id of [A, B]) {
  await kontext(id);
  await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [id]);
}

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

test("Vorspann-Fristen: faellige Fristen aller Mandanten mit Art der Frist, nicht kuenftige, nicht gesetzte", async () => {
  await zeileAnlegen(A, "v_a", { klingel: "-1 minute", wiedergabe: "1 hour" });
  await zeileAnlegen(B, "v_b", { wiedergabe: "-2 hours", elBein: "-1 second" });
  await zeileAnlegen(A, "v_ohne");
  const treffer = await speicher.faelligeFristen(ANFRAGE);
  assert.deepEqual(kurz(treffer), ["v_a:klingel", "v_b:elBein", "v_b:wiedergabe"]);
  const b = treffer.find((eintrag) => eintrag.callId === "v_b" && eintrag.frist === "wiedergabe");
  assert.equal(b.tenantId, B);
  assert.equal(b.versuche, 1);
  assert.equal(b.faelligAt, (await fristen("v_b")).wiedergabe.faellig_um.toISOString());
  assert.ok(Date.parse(b.faelligAt) < Date.parse(treffer.find((eintrag) => eintrag.frist === "elBein").faelligAt));
});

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

test("Vorspann-Fristen: das Limit gilt je Mandant und Frist", async () => {
  for (const id of ["v_l1", "v_l2", "v_l3"]) await zeileAnlegen(A, id, { elBein: "-1 minute" });
  const treffer = await speicher.faelligeFristen({ ...ANFRAGE, limitJeMandant: 2 });
  assert.equal(treffer.filter((eintrag) => eintrag.callId.startsWith("v_l")).length, 2);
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

test("Vorspann-Fristen: setze fuer einen fremden Mandanten oder eine fehlende Zeile aendert nichts", async () => {
  await zeileAnlegen(A, "v_fremd");
  await speicher.setzeVorspannFrist({ tenantId: B, callId: "v_fremd", frist: "klingel", faelligAt: VERGANGEN });
  await speicher.setzeVorspannFrist({ tenantId: A, callId: "v_weg", frist: "klingel", faelligAt: VERGANGEN });
  assert.deepEqual([await fristen("v_fremd"), await fristen("v_weg")], [{}, {}]);
  assert.deepEqual(kurz(await speicher.faelligeFristen(ANFRAGE)).filter((s) => s.startsWith("v_fremd") || s.startsWith("v_weg")), []);
});

test("Vorspann-Fristen: ein Lesefehler wirft statt eine leere Liste zu liefern und steht im Fehlerlog", async (t) => {
  const meldungen = [];
  t.mock.method(console, "error", (...teile) => meldungen.push(teile));
  await db.query("ALTER TABLE anruf_frist RENAME COLUMN faellig_um TO faellig_kaputt");
  await assert.rejects(speicher.faelligeFristen(ANFRAGE));
  assert.equal(meldungen.length, 1);
  assert.equal(meldungen[0][0], "[vorspann-fristen] faellige Fristen lesen fehlgeschlagen:");
  assert.match(meldungen[0][1], /faellig_um/);
  await db.query("ALTER TABLE anruf_frist RENAME COLUMN faellig_kaputt TO faellig_um");
});
