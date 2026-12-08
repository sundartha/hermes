import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { zeilenBis } from "./hermes-mit-postgres.js";
import { mitInstanzenAufEchtemPostgres } from "./instanzen-auf-echtem-postgres.js";
import { antwortNachWartezeit, signierteZustellung } from "./zwei-instanzen-postgres.js";

const ZEITGRENZE_MS = 120_000;
const WARTEZEIT_MS = 20_000;
const SPEICHER_WARTEGRENZE_MS = 30_000;
const EINE_ZEILE = 1;
const HTTP_OK = 200;
const JE_WEG = 5;
const GLEICHZEITIGE = 10;
const MELDUNG_VON_A = 1;
const MELDUNGEN_VON_BEIDEN = 2;
const ENDSTAENDE = Object.freeze(["cancelled", "completed"]);
const ZEILE_SQL = "SELECT status, ended_at FROM call WHERE id = $1";
const UNBEANTWORTET_SQL = "UPDATE call SET answered_at = NULL WHERE id = $1";
const ANGENOMMEN_SQL = "SELECT answered_at FROM call WHERE id = $1";
const MELDUNGEN_SQL = "SELECT count(*)::int AS anzahl FROM notification WHERE call_id = $1";
const AKTIVE_SQL = "SELECT count(*)::int AS anzahl FROM call WHERE id = ANY($1) AND status = 'active'";

const kennungen = (stamm, anzahl) => Array.from({ length: anzahl }, (_leer, nr) => `call_${stamm}_${nr}`);

async function brecheAb(instanz, callId) {
  const antwort = await abrufMitFrist(
    `${instanz.localUrl}/api/calls/${callId}/cancel`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
    { wartezeitMs: WARTEZEIT_MS },
  );
  assert.equal(antwort.status, HTTP_OK);
}

async function melde({ instanz, signer }, callId, callStatus) {
  const felder = { CallSid: `CA_${callId}`, CallStatus: callStatus };
  const zustellung = { ...signierteZustellung(signer, { callId, felder }), pfad: `/voice/status?callId=${callId}` };
  const antwort = await antwortNachWartezeit(instanz, zustellung, WARTEZEIT_MS);
  assert.equal(antwort.status, HTTP_OK);
}

async function angezeigterStatus(instanz, callId) {
  const antwort = await abrufMitFrist(`${instanz.localUrl}/api/calls/${callId}`, {}, { wartezeitMs: WARTEZEIT_MS });
  assert.equal(antwort.status, HTTP_OK);
  return (await antwort.json()).status;
}

const zeileVon = async (sql, callId) => (await sql(ZEILE_SQL, [callId])).rows[0];

async function pruefeAktivGeseedet(sql, callIds) {
  const { anzahl } = (await sql(AKTIVE_SQL, [callIds])).rows[0];
  assert.equal(anzahl, callIds.length, "alle Anrufe stehen vor dem Ende aktiv in der Datenbank");
}

async function beendeteZeile(sql, callId) {
  const [zeile] = await zeilenBis(
    async () => (await sql(ZEILE_SQL, [callId])).rows,
    (zeilen) => zeilen[0].status !== "active",
    SPEICHER_WARTEGRENZE_MS,
  );
  return zeile;
}

const meldungenBis = (sql, callId, mindestens) =>
  zeilenBis(
    async () => (await sql(MELDUNGEN_SQL, [callId])).rows,
    (zeilen) => zeilen[0].anzahl >= mindestens,
    SPEICHER_WARTEGRENZE_MS,
  );

async function pruefeEndstand({ instanzen, sql }, callId, erwartet) {
  const zeile = await beendeteZeile(sql, callId);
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
      await Promise.all(
        abgebrochene.map(async (callId) => {
          await brecheAb(a, callId);
          await pruefeEndstand(umgebung, callId, "cancelled");
        }),
      );
      await Promise.all(
        gemeldete.map(async (callId) => {
          await melde({ instanz: b, signer: umgebung.signer }, callId, "completed");
          await pruefeEndstand(umgebung, callId, "completed");
        }),
      );
    });
  },
);

test(
  "Anrufende auf zwei Prozessen: Abbruch auf A und Meldung completed auf B zugleich ergeben genau ein Ende, das keiner der Prozesse als aktiv zeigt",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const anrufe = kennungen("zugleich", GLEICHZEITIGE);
    await mitInstanzenAufEchtemPostgres(t, { anrufe }, async ({ instanzen, sql, signer }) => {
      const [a, b] = instanzen;
      await pruefeAktivGeseedet(sql, anrufe);
      await Promise.all(
        anrufe.map(async (callId) => {
          await Promise.all([brecheAb(a, callId), melde({ instanz: b, signer }, callId, "completed")]);
          const zeile = await beendeteZeile(sql, callId);
          assert.ok(ENDSTAENDE.includes(zeile.status), `${callId} endet als ${zeile.status}`);
          assert.ok(zeile.ended_at, `${callId} ohne ended_at`);
          for (const instanz of instanzen) assert.notEqual(await angezeigterStatus(instanz, callId), "active", callId);
        }),
      );
    });
  },
);

test(
  "Anrufende auf zwei Prozessen: eine spaete Meldung an B, das den Anruf noch als aktiv haelt, laesst den Abbruch von A stehen",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const callId = "call_spaete_meldung";
    await mitInstanzenAufEchtemPostgres(t, { anrufe: [callId] }, async ({ instanzen, sql, signer }) => {
      const [a, b] = instanzen;
      await pruefeAktivGeseedet(sql, [callId]);
      assert.equal((await sql(UNBEANTWORTET_SQL, [callId])).rowCount, EINE_ZEILE, "Anruf als unbeantwortet geseedet");
      await melde({ instanz: b, signer }, callId, "in-progress");
      await zeilenBis(
        async () => (await sql(ANGENOMMEN_SQL, [callId])).rows,
        (zeilen) => Boolean(zeilen[0].answered_at),
        SPEICHER_WARTEGRENZE_MS,
      );
      await brecheAb(a, callId);
      const nachAbbruch = await zeileVon(sql, callId);
      assert.equal(nachAbbruch.status, "cancelled");
      assert.ok(nachAbbruch.ended_at);
      await meldungenBis(sql, callId, MELDUNG_VON_A);
      await melde({ instanz: b, signer }, callId, "no-answer");
      await meldungenBis(sql, callId, MELDUNGEN_VON_BEIDEN);
      assert.deepEqual(await zeileVon(sql, callId), nachAbbruch);
    });
  },
);
