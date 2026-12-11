import assert from "node:assert/strict";
import { test } from "node:test";

import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { echteDatenbank } from "./echtes-postgres.js";
import { mitGestartetemHermes } from "./pg-start-umgebung.js";
import { neuUndVorgaenger, vorgaengerStarten } from "./vorgaenger.js";
import { anfrage } from "./zwei-prozesse.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 180_000;
const MANDANT = "owner";
const ENTFERNT = ["summary_sms_sent_at", "summary_mail_sent_at", "not_placed_mail_sent_at"];
const ANRUFER = "+4915112346630";
const SID = "v3:6630-h2-vorgaenger";
const NUMMER_SQL = "SELECT e164 FROM number WHERE tenant_id = $1";
const SPALTEN_SQL = "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'call'";
const ZEILEN_SQL = "SELECT id, tenant_id, direction, from_e164, to_e164, twilio_sid, status, started_at FROM call ORDER BY id";
const ZEILEN_VOR_0041 = [
  ["c-6630-a", "2030-01-02T03:04:05.000Z", "2030-01-02T03:04:06.000Z", null],
  ["c-6630-b", null, null, "2030-01-02T03:04:07.000Z"],
  ["c-6630-c", null, null, null],
];

function starten(adresse, zusatz = {}) {
  return mitGestartetemHermes(
    adresse,
    { HERMES_DEPLOY_TOKEN: "versandmarken-loeschen-deploy-token-mindestens-32", ...zusatz },
    async (prozess) => (await abrufMitFrist(`${prozess.localUrl}/healthz`)).status,
  );
}

async function spalten(verbindung) {
  return (await verbindung.query(SPALTEN_SQL)).rows.map((zeile) => zeile.column_name);
}

async function gestarteteDatenbank(t) {
  const db = await echteDatenbank(t);
  if (!db) return null;
  assert.equal(await starten(db.adresse), HTTP_OK);
  return { db, verbindung: await db.verbinden() };
}

async function zeilenSchreiben(verbindung) {
  await verbindung.query("BEGIN");
  await verbindung.query("SELECT set_config('app.current_tenant', $1, true)", [MANDANT]);
  for (const [id, sms, mail, nichtGewaehlt] of ZEILEN_VOR_0041) {
    await verbindung.query(
      `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, summary_sms_sent_at, summary_mail_sent_at, not_placed_mail_sent_at)
       VALUES ($1, $2, 'token', 'outbound', 'completed', '2030-01-01T00:00:00.000Z', $3, $4, $5)`,
      [id, MANDANT, sms, mail, nichtGewaehlt],
    );
  }
  await verbindung.query("COMMIT");
}

async function zeilenLesen(verbindung) {
  await verbindung.query("BEGIN");
  await verbindung.query("SELECT set_config('app.current_tenant', $1, true)", [MANDANT]);
  const { rows } = await verbindung.query(ZEILEN_SQL);
  await verbindung.query("COMMIT");
  return rows;
}

test(
  "Abnahme 2: Stand 0039 mit gefüllten Zeilen in call startet, die drei Spalten fehlen, alle anderen Spalten und Zeilen bleiben",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const db = await echteDatenbank(t);
    if (!db) return;
    const vorgaenger = await vorgaengerStarten(t, { adresse: db.adresse, env: {} });
    assert.equal((await anfrage(vorgaenger, "/healthz")).status, HTTP_OK);
    await vorgaenger.stop();
    const verbindung = await db.verbinden();
    const vorher = await spalten(verbindung);
    for (const spalte of ENTFERNT) assert.ok(vorher.includes(spalte), spalte);
    await zeilenSchreiben(verbindung);
    const zeilenVorher = await zeilenLesen(verbindung);
    assert.equal(zeilenVorher.length, ZEILEN_VOR_0041.length);

    assert.equal(await starten(db.adresse), HTTP_OK);

    const nachher = await spalten(verbindung);
    assert.deepEqual(vorher.filter((name) => !nachher.includes(name)).sort(), [...ENTFERNT].sort());
    assert.deepEqual(nachher, vorher.filter((name) => !ENTFERNT.includes(name)));
    assert.deepEqual(await zeilenLesen(verbindung), zeilenVorher);
  },
);

test(
  "Abnahme 3: leere Datenbank, Datenbank ohne schema_migrations und zweiter Start antworten 200, die drei Spalten fehlen",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const bereit = await gestarteteDatenbank(t);
    if (!bereit) return;
    const { db, verbindung } = bereit;
    const leer = await spalten(verbindung);
    for (const spalte of ENTFERNT) assert.ok(!leer.includes(spalte), spalte);
    assert.ok(leer.includes("billed_at"));

    assert.equal(await starten(db.adresse), HTTP_OK);
    assert.deepEqual(await spalten(verbindung), leer);

    await verbindung.query("DROP TABLE schema_migrations");
    assert.equal(await starten(db.adresse), HTTP_OK);
    assert.deepEqual(await spalten(verbindung), leer);
    const { rows } = await verbindung.query("SELECT name FROM schema_migrations WHERE version = 40");
    assert.deepEqual(rows, [{ name: "0041_anruf_versandmarken_loeschen" }]);
  },
);

test(
  "Abnahme 4: der Vorgänger mit H1 nimmt auf der Datenbank im neuen Stand einen Anruf über /voice/incoming an, GET /api/calls/:id antwortet 200",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const bereit = await neuUndVorgaenger(t, elInboundInitSpawnEnv("agent_vorgaenger"));
    if (!bereit) return;
    const { db, vorgaenger } = bereit;
    const verbindung = await db.verbinden();
    const vorhanden = await spalten(verbindung);
    for (const spalte of ENTFERNT) assert.ok(!vorhanden.includes(spalte), spalte);
    const { rows: nummern } = await verbindung.query(NUMMER_SQL, [MANDANT]);
    const nummer = nummern[0].e164;

    const antwort = await abrufMitFrist(`${vorgaenger.localUrl}/voice/incoming`, {
      method: "POST",
      body: new URLSearchParams({ CallSid: SID, From: ANRUFER, To: nummer }),
    });
    assert.equal(antwort.status, HTTP_OK);

    await verbindung.query("BEGIN");
    await verbindung.query("SELECT set_config('app.current_tenant', $1, true)", [MANDANT]);
    const { rows } = await verbindung.query("SELECT id FROM call WHERE twilio_sid = $1", [SID]);
    await verbindung.query("COMMIT");
    assert.equal(rows.length, 1);
    assert.equal((await abrufMitFrist(`${vorgaenger.localUrl}/api/calls/${rows[0].id}`)).status, HTTP_OK);
  },
);
