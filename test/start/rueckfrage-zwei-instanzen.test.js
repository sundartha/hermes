import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { postgresAenderungen, starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const LEBEN_FRIST_S = 30;
const EINMAL = 1;
const MINUTE_MS = 60_000;
const KENNUNG = /^.+:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RUECKFRAGEN_GESCHLOSSEN = "[boot] verwaiste Rueckfragen geschlossen";
const ANRUF = "call_rueckfrage_zwei";
const MANDANT = BOOTSTRAP_TENANT_ID;
const ALTE_ZEILE = "alt-host:00000000-0000-4000-8000-000000000001";
const JUNGE_ZEILE = "jung-host:00000000-0000-4000-8000-000000000002";
const FREMD = "fremd-host:00000000-0000-4000-8000-000000000003";
const SICHTBARER_HOST = "render-host-nicht-zeigen";
const GEHEIME_KENNUNG = `${SICHTBARER_HOST}:00000000-0000-4000-8000-000000000006`;

async function mitDatenbank(t, lauf) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  const verwaltung = new URL(process.env[POSTGRES_VARIABLE]);
  verwaltung.pathname = new URL(db.adresse).pathname;
  await mitVerbindung(verwaltung.href, (sql) => lauf({ db, sql }));
}

async function starteInstanz(t, db) {
  const instanz = await starteHermesAufEchtemPostgres(db.adresse, {});
  t.after(() => instanz.stop());
  return instanz;
}

async function lebenszeichen(sql) {
  const { rows } = await sql.query(
    `SELECT kennung, gemeldet_um, extract(epoch FROM now() - gemeldet_um)::float AS alter_s
       FROM instanz_lebenszeichen ORDER BY kennung`,
  );
  return rows;
}

const beobachtung = (aenderungen, instanz) => ({
  quellen: [aenderungen, instanz.ereignisse],
  kind: instanz.child,
  ausgabe: () => instanz.stdout,
});

async function offeneRueckfrageAnlegen(sql, besitzer, id = ANRUF) {
  const angenommenUm = new Date(Date.now() - MINUTE_MS).toISOString();
  const frage = { id: "c0", seq: 0, questions: ["Passt Donnerstag?"], status: "open", askedAt: new Date().toISOString(), answeredAt: null, answeredFacts: 0 };
  await sql.query(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, max_duration_s, consults, instanz)
     VALUES ($1, $2, 'token', 'outbound', 'active', $3, $3, 3600, $4::jsonb, $5)`,
    [id, MANDANT, angenommenUm, JSON.stringify([frage]), besitzer],
  );
}

async function gespeicherteRueckfrage(sql, id = ANRUF) {
  const { rows } = await sql.query(`SELECT consults FROM call WHERE id = $1`, [id]);
  return rows[0].consults[0];
}

test("Lebenszeichen: A meldet sich beim Start mit seiner Kennung und erneuert die Zeit alle 10 Sekunden", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async ({ db, sql }) => {
    const a = await starteInstanz(t, db);
    const aenderungen = await postgresAenderungen(t, db.adresse);
    const [erste, ...weitere] = await lebenszeichen(sql);
    assert.equal(weitere.length, 0, "genau eine Zeile");
    assert.match(erste.kennung, KENNUNG);
    assert.ok(erste.alter_s < LEBEN_FRIST_S, `frisch nach Datenbankuhr: ${erste.alter_s}`);
    const spaeter = await warteBis(t, beobachtung(aenderungen, a), async () => {
      const [zeile] = await lebenszeichen(sql);
      return zeile.gemeldet_um > erste.gemeldet_um && zeile;
    });
    assert.equal(spaeter.kennung, erste.kennung);
  }),
);

test("Lebenszeichen: nach SIGTERM loescht A seine Zeile und sie erscheint bis zum Prozessende nicht wieder", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async ({ db, sql }) => {
    const a = await starteInstanz(t, db);
    assert.equal((await lebenszeichen(sql)).length, EINMAL);
    await a.stop();
    assert.equal(a.child.exitCode, 0, a.stdout);
    assert.deepEqual(await lebenszeichen(sql), []);
  }),
);

test("Lebenszeichen: Zeilen aelter als 10 Minuten werden im Takt geloescht, juengere bleiben", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async ({ db, sql }) => {
    const a = await starteInstanz(t, db);
    const aenderungen = await postgresAenderungen(t, db.adresse);
    await sql.query(
      `INSERT INTO instanz_lebenszeichen (kennung, gemeldet_um)
       VALUES ($1, now() - interval '11 minutes'), ($2, now() - interval '9 minutes')`,
      [ALTE_ZEILE, JUNGE_ZEILE],
    );
    await warteBis(t, beobachtung(aenderungen, a), async () => !(await lebenszeichen(sql)).some((zeile) => zeile.kennung === ALTE_ZEILE));
    assert.ok((await lebenszeichen(sql)).some((zeile) => zeile.kennung === JUNGE_ZEILE), "die juengere Zeile bleibt");
  }),
);

test("Sicht: Anruf-Ansichten des Gateways enthalten weder Kennung noch Hostnamen", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async ({ db, sql }) => {
    await (await starteInstanz(t, db)).stop();
    await sql.query(
      `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, ended_at, max_duration_s, instanz)
       VALUES ($1, $2, 'token', 'outbound', 'completed', $3, $3, 3600, $4)`,
      [ANRUF, MANDANT, new Date().toISOString(), GEHEIME_KENNUNG],
    );
    const srv = await starteInstanz(t, db);
    for (const pfad of [`/api/calls/${ANRUF}`, "/api/state", "/api/tenant-data/export"]) {
      const antwort = await abrufMitFrist(`${srv.localUrl}${pfad}`);
      const text = await antwort.text();
      assert.ok(text.includes(ANRUF), `${pfad} zeigt den Anruf: ${text.slice(0, 200)}`);
      assert.ok(!text.includes('"instanz"'), `${pfad} ohne Feld instanz`);
      assert.ok(!text.includes(SICHTBARER_HOST), `${pfad} ohne Hostnamen`);
    }
  }),
);

async function schemaAnlegen(t, db) {
  const a = await starteInstanz(t, db);
  await a.stop();
}

async function rueckfrageAmLebenden(t, db, sql) {
  await starteInstanz(t, db);
  const [{ kennung }] = await lebenszeichen(sql);
  await offeneRueckfrageAnlegen(sql, kennung);
}

const EINE_GESCHLOSSEN = /\[boot\] verwaiste Rueckfragen geschlossen: 1 Anrufe/;

async function ausgabeNachStartUndStopp(t, db) {
  const b = await starteInstanz(t, db);
  await b.stop();
  return b.stdout;
}

async function istGeschlossen(sql, id = ANRUF) {
  return (await gespeicherteRueckfrage(sql, id)).status !== "open";
}

test("Rueckfragen: B startet, waehrend A lebt und einen Anruf mit offener Rueckfrage fuehrt, und schliesst sie nicht", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async ({ db, sql }) => {
    await rueckfrageAmLebenden(t, db, sql);
    const ausgabe = await ausgabeNachStartUndStopp(t, db);
    assert.ok(!ausgabe.includes(RUECKFRAGEN_GESCHLOSSEN), ausgabe);
    assert.equal(await istGeschlossen(sql), false);
  }),
);

async function anrufMitRueckfrage(sql, { id, besitzer, status, frageStatus }) {
  await offeneRueckfrageAnlegen(sql, besitzer, id);
  await sql.query(
    `UPDATE call SET status = $2, consults = jsonb_set(consults, '{0,status}', to_jsonb($3::text)) WHERE id = $1`,
    [id, status, frageStatus],
  );
}

test("Rueckfragen: B fasst beim Start nur aktive Anrufe mit offener Rueckfrage eines Ausgefallenen an", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async ({ db, sql }) => {
    await schemaAnlegen(t, db);
    await offeneRueckfrageAnlegen(sql, FREMD, ANRUF);
    await anrufMitRueckfrage(sql, { id: "call_beendet_offen", besitzer: FREMD, status: "completed", frageStatus: "open" });
    await anrufMitRueckfrage(sql, { id: "call_aktiv_beantwortet", besitzer: FREMD, status: "active", frageStatus: "answered" });
    assert.match(await ausgabeNachStartUndStopp(t, db), EINE_GESCHLOSSEN);
    assert.equal(await istGeschlossen(sql, ANRUF), true);
    assert.equal(await istGeschlossen(sql, "call_beendet_offen"), false);
    assert.equal((await gespeicherteRueckfrage(sql, "call_aktiv_beantwortet")).status, "answered");
  }),
);
