import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { warteBis } from "../pg-helpers.js";
import { postgresAenderungen } from "./hermes-mit-postgres.js";
import { mitInstanzenAufEchtemPostgres } from "./instanzen-auf-echtem-postgres.js";
import { bisAnZeileWarten } from "./waehrend-el-wahl-hilfen.js";
import { antwortVon, signierteZustellung } from "./zwei-instanzen-postgres.js";

const ZEITGRENZE_MS = 120_000;
const EINE_ZEILE = 1;
const HTTP_OK = 200;
const JE_WEG = 5;
const GLEICHZEITIGE = 10;
const EINE_MELDUNG = 1;
const EINE_BUCHUNG = 1;
const ENDSTAENDE = Object.freeze(["cancelled", "failed"]);
const ZEILE_SQL = "SELECT status, ended_at FROM call WHERE id = $1";
const UNBEANTWORTET_SQL = "UPDATE call SET answered_at = NULL WHERE id = $1";
const STATUS_ZEILE = "[voice/status]";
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

const statusVerarbeitet = (t, { instanz, callId, status }) =>
  warteBis(t, { quellen: [instanz.ereignisse] }, () =>
    instanz.stdout.split("\n").some((zeile) => zeile.includes(STATUS_ZEILE) && zeile.includes(`"callId":"${callId}"`) && zeile.includes(`"status":"${status}"`)),
  );

const kennungen = (stamm, anzahl) => Array.from({ length: anzahl }, (_leer, nr) => `call_${stamm}_${nr}`);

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

test(
  "Anrufende auf zwei Prozessen: nur der Abbruch auf A endet als cancelled, nur die Meldung completed auf B als completed",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const abgebrochene = kennungen("nur_abbruch", JE_WEG);
    const gemeldete = kennungen("nur_meldung", JE_WEG);
    await mitInstanzenAufEchtemPostgres(t, { anrufe: [...abgebrochene, ...gemeldete] }, async (umgebung) => {
      const [a, b] = umgebung.instanzen;
      await pruefeAktivGeseedet(umgebung.sql, [...abgebrochene, ...gemeldete]);
      const warten = await wartenAuf(t, umgebung.sql);
      await Promise.all(
        abgebrochene.map(async (callId) => {
          await brecheAb(a, callId);
          await pruefeEndstand({ ...umgebung, warten }, callId, "cancelled");
        }),
      );
      await Promise.all(
        gemeldete.map(async (callId) => {
          await melde({ instanz: b, signer: umgebung.signer }, callId, "completed");
          await pruefeEndstand({ ...umgebung, warten }, callId, "completed");
        }),
      );
    });
  },
);

test(
  "Anrufende auf zwei Prozessen: Abbruch auf A und Meldung failed auf B zugleich ergeben ein Ende, eine Meldung an den Kunden und eine Buchung",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const anrufe = kennungen("zugleich", GLEICHZEITIGE);
    await mitInstanzenAufEchtemPostgres(t, { anrufe }, async ({ instanzen, sql, signer }) => {
      const [a, b] = instanzen;
      await pruefeAktivGeseedet(sql, anrufe);
      const warten = await wartenAuf(t, sql);
      await Promise.all(
        anrufe.map(async (callId) => {
          await Promise.all([brecheAb(a, callId), melde({ instanz: b, signer }, callId, "failed")]);
          const zeile = await beendeteZeile(warten, callId);
          assert.ok(ENDSTAENDE.includes(zeile.status), `${callId} endet als ${zeile.status}`);
          assert.ok(zeile.ended_at, `${callId} ohne ended_at`);
          for (const instanz of instanzen) assert.notEqual(await angezeigterStatus(instanz, callId), "active", callId);
        }),
      );
      for (const instanz of instanzen) await instanz.hintergrund.abwarten();
      for (const callId of anrufe) {
        const ergebnis = { meldungen: await meldungenZu(sql, callId), buchungen: await buchungenZu(sql, callId) };
        assert.deepEqual(ergebnis, { meldungen: EINE_MELDUNG, buchungen: EINE_BUCHUNG }, callId);
      }
    });
  },
);

test(
  "Anrufende auf zwei Prozessen: eine spaete Meldung an B, das den Anruf noch als aktiv haelt, laesst den Abbruch von A stehen und schickt dem Kunden keine zweite Meldung",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const callId = "call_spaete_meldung";
    const danach = "call_danach_an_b";
    await mitInstanzenAufEchtemPostgres(t, { anrufe: [callId, danach] }, async ({ instanzen, sql, signer }) => {
      const [a, b] = instanzen;
      await pruefeAktivGeseedet(sql, [callId, danach]);
      const warten = await wartenAuf(t, sql);
      for (const id of [callId, danach]) assert.equal((await sql(UNBEANTWORTET_SQL, [id])).rowCount, EINE_ZEILE, "Anruf als unbeantwortet geseedet");
      await melde({ instanz: b, signer }, callId, "in-progress");
      await statusVerarbeitet(t, { instanz: b, callId, status: "in-progress" });
      await brecheAb(a, callId);
      const nachAbbruch = await zeileVon(sql, callId);
      assert.equal(nachAbbruch.status, "cancelled");
      assert.ok(nachAbbruch.ended_at);
      await bisGemeldet(warten, callId);
      await melde({ instanz: b, signer }, callId, "no-answer");
      await statusVerarbeitet(t, { instanz: b, callId, status: "no-answer" });
      await melde({ instanz: b, signer }, danach, "no-answer");
      await bisGemeldet(warten, danach);
      assert.equal(await meldungenZu(sql, callId), EINE_MELDUNG, "A hat das Ende gespeichert und gemeldet, eine Meldung von B waere doppelt");
      assert.deepEqual(await zeileVon(sql, callId), nachAbbruch);
    });
  },
);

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

test(
  "Bricht ein Kunde einen Anruf ab, dessen Ende gerade anders gespeichert wird, nennt die Antwort nur das gespeicherte Ende",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const anrufe = ["call_aufgelegt", "call_gescheitert", "call_schon_abgebrochen"];
    await mitInstanzenAufEchtemPostgres(t, { anzahl: 1, anrufe }, async ({ instanzen: [instanz], sql }) => {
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
  },
);
