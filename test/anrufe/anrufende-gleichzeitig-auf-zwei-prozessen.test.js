import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { weltDerDatei } from "../gemeinsam/datei-kontext.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { warteBis } from "../pg-helpers.js";
import { postgresAenderungen } from "./hermes-mit-postgres.js";
import { mitInstanzenAufEchtemPostgres } from "./instanzen-auf-echtem-postgres.js";
import { bisAnZeileWarten } from "./waehrend-el-wahl-hilfen.js";
import { antwortVon, signierteZustellung } from "./zwei-instanzen-postgres.js";

const EINE_ZEILE = 1;
const HTTP_OK = 200;
const JE_WEG = 5;
const GLEICHZEITIGE = 10;
const EINE_MELDUNG = 1;
const EINE_BUCHUNG = 1;
const ENDSTAENDE = Object.freeze(["cancelled", "failed"]);
const ZEILE_SQL = "SELECT status, ended_at FROM call WHERE id = $1";
const UNBEANTWORTET_SQL = "UPDATE call SET answered_at = NULL WHERE id = $1";
const MELDUNGEN_SQL = "SELECT count(*)::int AS anzahl FROM notification WHERE call_id = $1";
const BUCHUNGEN_SQL = "SELECT count(*)::int AS anzahl FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'";
const AKTIVE_SQL = "SELECT count(*)::int AS anzahl FROM call WHERE id = ANY($1) AND status = 'active'";
const ENDE_SPEICHERN_SQL = "UPDATE call SET status = $2, ended_at = now()::text WHERE id = $1 AND status = 'active'";
const DATENBANK_SQL = "SELECT current_database() AS name";

const adresseVon = async (sql) => `postgres:///${(await sql(DATENBANK_SQL)).rows[0].name}`;

async function wartenAuf(t, sql) {
  return { t, sql, aenderungen: await postgresAenderungen(t, await adresseVon(sql)) };
}

const sqlBis = ({ t, aenderungen }, bedingung) => warteBis(t, { quellen: [aenderungen] }, bedingung);

const kennungen = (stamm, anzahl) => Array.from({ length: anzahl }, (_leer, nr) => `call_${stamm}_${nr}`);
const ABGEBROCHENE = kennungen("nur_abbruch", JE_WEG);
const GEMELDETE = kennungen("nur_meldung", JE_WEG);
const ZUGLEICH_BEENDETE = kennungen("zugleich", GLEICHZEITIGE);
const SPAET_GEMELDETER = "call_spaete_meldung";
const DANACH_BEENDETER = "call_danach_an_b";
const ANDERS_BEENDETE = ["call_aufgelegt", "call_gescheitert", "call_schon_abgebrochen"];

const welt = await weltDerDatei((kontext, lauf) =>
  mitInstanzenAufEchtemPostgres(kontext, { anrufe: [...ABGEBROCHENE, ...GEMELDETE, ...ZUGLEICH_BEENDETE, SPAET_GEMELDETER, DANACH_BEENDETER, ...ANDERS_BEENDETE] }, lauf),
);
const ZWEI_PROZESSE = { timeout: 120_000, skip: welt ? false : "kein Postgres" };

async function brecheAb(instanz, callId) {
  const antwort = await abrufMitFrist(
    `${instanz.localUrl}/api/calls/${callId}/cancel`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
  );
  assert.equal(antwort.status, HTTP_OK);
  return antwort.json();
}

async function melde({ instanz, signer }, callId, callStatus) {
  const felder = { CallSid: `CA_${callId}`, CallStatus: callStatus };
  const zustellung = { ...signierteZustellung(signer, { callId, felder }), pfad: `/voice/status?callId=${callId}` };
  const antwort = await antwortVon(instanz, zustellung);
  assert.equal(antwort.status, HTTP_OK);
}

async function angezeigterStatus(instanz, callId) {
  const antwort = await abrufMitFrist(`${instanz.localUrl}/api/calls/${callId}`);
  assert.equal(antwort.status, HTTP_OK);
  return (await antwort.json()).status;
}

const zeileVon = async (sql, callId) => (await sql(ZEILE_SQL, [callId])).rows[0];

async function pruefeAktivGeseedet(sql, callIds) {
  const { anzahl } = (await sql(AKTIVE_SQL, [callIds])).rows[0];
  assert.equal(anzahl, callIds.length, "alle Anrufe stehen vor dem Ende aktiv in der Datenbank");
}

function beendeteZeile(warten, callId) {
  const { sql } = warten;
  return sqlBis(warten, async () => {
    const [zeile] = (await sql(ZEILE_SQL, [callId])).rows;
    return zeile.status !== "active" && zeile;
  });
}

const meldungenZu = async (sql, callId) => (await sql(MELDUNGEN_SQL, [callId])).rows[0].anzahl;

const buchungenZu = async (sql, callId) => (await sql(BUCHUNGEN_SQL, [callId])).rows[0].anzahl;

const bisGemeldet = (warten, callId) => sqlBis(warten, async () => (await meldungenZu(warten.sql, callId)) >= EINE_MELDUNG);

async function pruefeEndstand({ instanzen, warten }, callId, erwartet) {
  const zeile = await beendeteZeile(warten, callId);
  assert.equal(zeile.status, erwartet, callId);
  assert.ok(zeile.ended_at, `${callId} ohne ended_at`);
  for (const instanz of instanzen) assert.equal(await angezeigterStatus(instanz, callId), erwartet, callId);
}

test("Anrufende auf zwei Prozessen: nur der Abbruch auf A endet als cancelled, nur die Meldung completed auf B als completed", ZWEI_PROZESSE, async (t) => {
  const { instanzen: [a, b], sql, signer } = welt;
  await pruefeAktivGeseedet(sql, [...ABGEBROCHENE, ...GEMELDETE]);
  const warten = await wartenAuf(t, sql);
  await Promise.all(
    ABGEBROCHENE.map(async (callId) => {
      await brecheAb(a, callId);
      await pruefeEndstand({ ...welt, warten }, callId, "cancelled");
    }),
  );
  await Promise.all(
    GEMELDETE.map(async (callId) => {
      await melde({ instanz: b, signer }, callId, "completed");
      await pruefeEndstand({ ...welt, warten }, callId, "completed");
    }),
  );
});

test("Anrufende auf zwei Prozessen: Abbruch auf A und Meldung failed auf B zugleich ergeben ein Ende, eine Meldung an den Kunden und eine Buchung", ZWEI_PROZESSE, async (t) => {
  const { instanzen, sql, signer } = welt;
  const [a, b] = instanzen;
  await pruefeAktivGeseedet(sql, ZUGLEICH_BEENDETE);
  const warten = await wartenAuf(t, sql);
  await Promise.all(
    ZUGLEICH_BEENDETE.map(async (callId) => {
      await Promise.all([brecheAb(a, callId), melde({ instanz: b, signer }, callId, "failed")]);
      const zeile = await beendeteZeile(warten, callId);
      assert.ok(ENDSTAENDE.includes(zeile.status), `${callId} endet als ${zeile.status}`);
      assert.ok(zeile.ended_at, `${callId} ohne ended_at`);
      for (const instanz of instanzen) assert.notEqual(await angezeigterStatus(instanz, callId), "active", callId);
    }),
  );
  for (const instanz of instanzen) await instanz.hintergrund.abwarten();
  for (const callId of ZUGLEICH_BEENDETE) {
    const ergebnis = { meldungen: await meldungenZu(sql, callId), buchungen: await buchungenZu(sql, callId) };
    assert.deepEqual(ergebnis, { meldungen: EINE_MELDUNG, buchungen: EINE_BUCHUNG }, callId);
  }
});

test("Anrufende auf zwei Prozessen: eine spaete Meldung an B, das den Anruf noch als aktiv haelt, laesst den Abbruch von A stehen und schickt dem Kunden keine zweite Meldung", ZWEI_PROZESSE, async (t) => {
  const { instanzen: [a, b], sql, signer } = welt;
  await pruefeAktivGeseedet(sql, [SPAET_GEMELDETER, DANACH_BEENDETER]);
  const warten = await wartenAuf(t, sql);
  for (const id of [SPAET_GEMELDETER, DANACH_BEENDETER]) assert.equal((await sql(UNBEANTWORTET_SQL, [id])).rowCount, EINE_ZEILE, "Anruf als unbeantwortet geseedet");
  await melde({ instanz: b, signer }, SPAET_GEMELDETER, "in-progress");
  await b.hintergrund.abwarten();
  await brecheAb(a, SPAET_GEMELDETER);
  const nachAbbruch = await zeileVon(sql, SPAET_GEMELDETER);
  assert.equal(nachAbbruch.status, "cancelled");
  assert.ok(nachAbbruch.ended_at);
  await bisGemeldet(warten, SPAET_GEMELDETER);
  await melde({ instanz: b, signer }, SPAET_GEMELDETER, "no-answer");
  await b.hintergrund.abwarten();
  await melde({ instanz: b, signer }, DANACH_BEENDETER, "no-answer");
  await bisGemeldet(warten, DANACH_BEENDETER);
  assert.equal(await meldungenZu(sql, SPAET_GEMELDETER), EINE_MELDUNG, "A hat das Ende gespeichert und gemeldet, eine Meldung von B waere doppelt");
  assert.deepEqual(await zeileVon(sql, SPAET_GEMELDETER), nachAbbruch);
});

async function brecheAbWaehrendEndeGespeichertWird(t, { instanz, sql, sperren }, { callId, status }) {
  let abbruch;
  await sql("BEGIN");
  try {
    const { rowCount } = await sql(ENDE_SPEICHERN_SQL, [callId, status]);
    assert.equal(rowCount, EINE_ZEILE, "Testaufbau: das andere Ende trifft den aktiven Anruf");
    abbruch = brecheAb(instanz, callId);
    await bisAnZeileWarten(t, sperren, EINE_ZEILE);
  } finally {
    await sql("COMMIT");
  }
  return abbruch;
}

test("Bricht ein Kunde einen Anruf ab, dessen Ende gerade anders gespeichert wird, nennt die Antwort nur das gespeicherte Ende", ZWEI_PROZESSE, async (t) => {
  const { instanzen: [instanz], sql } = welt;
  const lage = { instanz, sql, sperren: await sperrAenderungen(t, await adresseVon(sql)) };
  const antworten = {
    completed: await brecheAbWaehrendEndeGespeichertWird(t, lage, { callId: "call_aufgelegt", status: "completed" }),
    failed: await brecheAbWaehrendEndeGespeichertWird(t, lage, { callId: "call_gescheitert", status: "failed" }),
    cancelled: await brecheAbWaehrendEndeGespeichertWird(t, lage, { callId: "call_schon_abgebrochen", status: "cancelled" }),
  };
  assert.deepEqual(antworten, {
    completed: { status: "completed" },
    failed: { status: "failed" },
    cancelled: { status: "cancelled" },
  });
});
