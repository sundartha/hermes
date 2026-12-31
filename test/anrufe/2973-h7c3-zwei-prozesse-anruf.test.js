import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";

import { BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";
import { POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import {
  anrufAnBis,
  mandantenAbruf,
  postgresAenderungen,
  postgresVorhanden,
  seedeMandant,
  starteAnAnbieter,
  starteAttrappeMitGespraechsende,
  transkriptSql,
} from "./hermes-mit-postgres.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const ALT_ISO = "2026-01-01T00:00:00.000Z";
const SEGMENT_ZEIT = "2026-01-01T00:00:01.000Z";
const ALTES_ZIEL = "+4915112345602";
const kunde = (name, stelle) =>
  Object.freeze({ id: `tenant_h7c3_${name}`, sub: `sub-h7c3-${name}`, e164: `+49305550003${stelle}`, privateNumber: `+49151123409${stelle}` });
const SICHTBAR = kunde("sichtbar", "31");
const GETRENNT = kunde("getrennt", "32");
const FREMD = kunde("fremd", "33");
const AUFBEWAHRT = kunde("aufbewahrt", "34");
const KUNDEN = [SICHTBAR, GETRENNT, FREMD, AUFBEWAHRT];
const GESPRAECH_LAUFEND = Object.freeze([
  ["agent", "Guten Tag, hier ist die KI-Assistentin von Mandant Test."],
  ["caller", "Ja, bitte sehr, worum geht es?"],
  ["agent", "Ich moechte einen Termin am Donnerstag vereinbaren."],
  ["caller", "Donnerstag um zehn Uhr passt."],
]);
const GESPRAECH_TEXTE = GESPRAECH_LAUFEND.map(([, text]) => text);
const VORSPANN_ZEILEN = 1;
const ERGEBNIS_ABFRAGE_MS = "200";
const GESPRAECH = Object.freeze([
  ["caller", "Guten Tag, ich rufe wegen des Termins an."],
  ["agent", "Hier ist die KI-Assistentin, wie kann ich helfen?"],
  ["caller", "Passt der Donnerstag um zehn Uhr?"],
]);
const ANRUF_FELDER = Object.freeze(["id", "direction", "from", "to", "goal", "status", "tenantId"]);
const SEGMENT_SQL = `INSERT INTO transcript_segment (call_id, tenant_id, role, text, at) VALUES ($1,$2,$3,$4,$5)`;
const ALTER_ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164,
  to_e164, goal, started_at, ended_at, max_duration_s, provider)
  VALUES ($1, $2, $3, 'outbound', 'completed', $4, $5, 'Altes Ziel', $6, $6, 600, 'telnyx')`;
const ZEILEN_SQL = `SELECT
  (SELECT count(*)::int FROM call WHERE id = $1) AS anrufe,
  (SELECT count(*)::int FROM transcript_segment WHERE call_id = $1) AS zeilen`;

const holeZustand = async (prozess, mandant) => {
  const antwort = await mandantenAbruf(prozess, mandant.sub).hole("/api/state");
  assert.equal(antwort.status, HTTP_OK);
  return antwort.json();
};

const textzeilenVon = (anruf) => anruf.transcript.slice(VORSPANN_ZEILEN).map((zeile) => zeile.text);
const anrufVon = (zustand, id) => zustand.calls.find((anruf) => anruf.id === id);
const felderVon = (anruf) => Object.fromEntries(ANRUF_FELDER.map((feld) => [feld, anruf[feld]]));
const gestartet = (anruf) => Boolean(anruf.konversation);

async function zeilenAnlegen(sql, { callId, mandant }, zeilen) {
  for (const [rolle, text] of zeilen) {
    await sql(SEGMENT_SQL, [callId, mandant.id, rolle, text, SEGMENT_ZEIT]);
  }
}

function adminAdresse(rollenAdresse) {
  const url = new URL(process.env[POSTGRES_VARIABLE]);
  url.pathname = new URL(rollenAdresse).pathname;
  return url.href;
}

async function mitZweiProzessen(t, lauf) {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const db = await echteDatenbankMitRolle(t);
  const verwaltung = new pg.Client({ connectionString: adminAdresse(db.adresse) });
  await verwaltung.connect();
  const anbieter = await starteAttrappeMitGespraechsende({ t });
  const env = {
    ELEVENLABS_INBOUND_TENANT_IDS: [BOOTSTRAP_TENANT_ID, ...KUNDEN.map(({ id }) => id)].join(","),
    ELEVENLABS_RESULT_POLL_MS: ERGEBNIS_ABFRAGE_MS,
    RETENTION_DAYS: "30",
  };
  const gestartetProzesse = [];
  const starte = async () => {
    const prozess = await starteAnAnbieter({ ...db, t }, anbieter, env);
    gestartetProzesse.push(prozess);
    return prozess;
  };
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  try {
    await (await starte()).stop();
    for (const mandant of KUNDEN) await seedeMandant(sql, mandant);
    const aenderungen = await postgresAenderungen(t, db.adresse);
    const a = await starte();
    const b = await starte();
    await lauf({ a, b, starte, sql, aenderungen });
  } finally {
    await Promise.all(gestartetProzesse.map((prozess) => prozess.stop()));
    await anbieter.schliessen();
    await verwaltung.end();
  }
}

async function legeAnrufInAAn(t, { a, sql, aenderungen }, mandant) {
  const ziel = mandant.privateNumber;
  const antwort = await mandantenAbruf(a, mandant.sub).rufeAn(ziel);
  assert.equal(antwort.status, HTTP_OK);
  const angelegt = await anrufAnBis(sql, { ziel, genug: gestartet, t, aenderungen });
  await transkriptSql(sql, angelegt, { anzahl: VORSPANN_ZEILEN, t, aenderungen });
  await zeilenAnlegen(sql, { callId: angelegt.id, mandant }, GESPRAECH_LAUFEND);
  await transkriptSql(sql, angelegt, { anzahl: GESPRAECH_LAUFEND.length + VORSPANN_ZEILEN, t, aenderungen });
  return angelegt.id;
}

async function altenAnrufAnlegen(sql, id, mandant) {
  await sql(ALTER_ANRUF_SQL, [id, mandant.id, `tok_${id}`, mandant.e164, ALTES_ZIEL, ALT_ISO]);
  await zeilenAnlegen(sql, { callId: id, mandant }, GESPRAECH);
}

const inDatenbank = async (sql, id) => (await sql(ZEILEN_SQL, [id])).rows[0];

test("Zwei Prozesse auf derselben Datenbank zeigen denselben Stand der Anrufe", { timeout: ZEITGRENZE_MS }, (haupt) =>
  mitZweiProzessen(haupt, async (prozesse) => {
    const { a, b, starte, sql } = prozesse;

    await haupt.test("einen Anruf samt Gespräch, den Prozess A angelegt hat, liefern Prozess B und ein erst danach gestarteter Prozess mit denselben Feldern und den Zeilen in gesprochener Reihenfolge", async (t) => {
      const callId = await legeAnrufInAAn(t, prozesse, SICHTBAR);
      const ausA = anrufVon(await holeZustand(a, SICHTBAR), callId);
      assert.deepEqual([ausA.to, ausA.direction, ausA.tenantId], [SICHTBAR.privateNumber, "outbound", SICHTBAR.id]);
      const danachGestartet = await starte();
      for (const [name, prozess] of Object.entries({ "Prozess B": b, "danach gestarteter Prozess": danachGestartet })) {
        const anruf = anrufVon(await holeZustand(prozess, SICHTBAR), callId);
        assert.deepEqual(felderVon(anruf), felderVon(ausA), name);
        assert.deepEqual(textzeilenVon(anruf), GESPRAECH_TEXTE, name);
      }
    });

    await haupt.test("ein anderer Kunde sieht den Anruf in keinem der beiden Prozesse", async (t) => {
      const callId = await legeAnrufInAAn(t, prozesse, GETRENNT);
      assert.ok(anrufVon(await holeZustand(b, GETRENNT), callId), "der eigene Kunde sieht ihn");
      assert.deepEqual((await holeZustand(a, FREMD)).calls, []);
      assert.deepEqual((await holeZustand(b, FREMD)).calls, []);
    });

    await haupt.test("löscht der Aufbewahrungslauf in Prozess B einen abgelaufenen Anruf samt Zeilen, sehen ihn beide Prozesse nicht mehr", async () => {
      const id = "call_h7c3_alt";
      await altenAnrufAnlegen(sql, id, AUFBEWAHRT);
      assert.ok(anrufVon(await holeZustand(a, AUFBEWAHRT), id), "vorher ist der Anruf da");
      await b.hintergrund.starte("aufbewahrung");
      assert.deepEqual(await inDatenbank(sql, id), { anrufe: 0, zeilen: 0 });
      assert.equal(anrufVon(await holeZustand(b, AUFBEWAHRT), id), undefined);
      assert.equal(anrufVon(await holeZustand(a, AUFBEWAHRT), id), undefined);
    });
  }),
);
