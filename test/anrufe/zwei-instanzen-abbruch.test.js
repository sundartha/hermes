import assert from "node:assert/strict";
import { test } from "node:test";

import { warteBis } from "../pg-helpers.js";
import { ersterAbrufNachAuflegen } from "./erster-abruf-nach-auflegen.js";
import { postgresVorhanden } from "./hermes-mit-postgres.js";
import { brecheAb, mitZweiInstanzenUndGespraechsende, sendeEnde } from "./zwei-instanzen-kernwege-hilfen.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const STATUS_SQL = "SELECT status, failure_reason FROM call WHERE id = $1";
const GESPRAECH = Object.freeze([
  { role: "agent", message: "Guten Tag, ich rufe wegen des Termins an." },
  { role: "user", message: "Ja, worum geht es genau?" },
]);

const ZEILEN_SQL = "SELECT count(*)::int AS anzahl FROM transcript_segment WHERE call_id = $1";
const VERBUNDEN_SQL = "SELECT count(bridged_at)::int AS anzahl FROM call WHERE id = $1";
const BENACHRICHTIGUNG_SQL = "SELECT count(*)::int AS anzahl FROM notification WHERE call_id = $1";

const anzahlBis = (t, { sql, aenderungen }, { abfrage, callId, mindestens }) =>
  warteBis(t, { quellen: [aenderungen] }, async () => (await sql(abfrage, [callId])).rows[0].anzahl >= mindestens);

const vorspannGesprochen = (t, hermes, callId) => anzahlBis(t, hermes, { abfrage: ZEILEN_SQL, callId, mindestens: 1 });

const verbunden = (t, hermes, callId) => anzahlBis(t, hermes, { abfrage: VERBUNDEN_SQL, callId, mindestens: 1 });

const endeVerarbeitet = (t, hermes, { callId, mindestens }) =>
  anzahlBis(t, hermes, { abfrage: BENACHRICHTIGUNG_SQL, callId, mindestens });

const aufgelegtVerarbeitet = (t, { instanz, aenderungen }, callId) =>
  warteBis(t, { quellen: [aenderungen, instanz.ereignisse] }, () =>
    instanz.stdout.includes(`[vorspann] verarbeitet ${JSON.stringify({ callId, ereignis: "aufgelegt" })}`),
  );

async function zeile(sql, callId) {
  return (await sql(STATUS_SQL, [callId])).rows[0];
}

test("T9 Abbruch auf B, danach Ende auf A: der Anruf bleibt abgebrochen und A ueberschreibt den Fehlergrund nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitZweiInstanzenUndGespraechsende(t, async ({ a, b, sql, rufeAn, beendeGespraech, aenderungen }) => {
    const callId = await rufeAn(a);
    await vorspannGesprochen(t, { sql, aenderungen }, callId);
    const abbruch = await brecheAb(b, callId);
    assert.equal(abbruch.status, HTTP_OK);
    assert.equal((await abbruch.json()).status, "cancelled");
    const nachAbbruch = await zeile(sql, callId);
    assert.equal(nachAbbruch.status, "cancelled");
    await endeVerarbeitet(t, { sql, aenderungen }, { callId, mindestens: 1 });
    beendeGespraech(`conv_${callId}`, GESPRAECH);
    await sendeEnde(a, callId);
    await aufgelegtVerarbeitet(t, { instanz: a, aenderungen }, callId);
    assert.equal(
      (await sql(BENACHRICHTIGUNG_SQL, [callId])).rows[0].anzahl,
      1,
      "der abgebrochene Anruf wird genau einmal gemeldet, auch nachdem A sein Ende verarbeitet hat",
    );
    assert.deepEqual(await zeile(sql, callId), nachAbbruch);
  });
});

test("T9 Ende auf A, danach Abbruch auf B: der beendete Anruf bleibt beendet und B meldet seinen Endstatus", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitZweiInstanzenUndGespraechsende(t, async ({ a, b, sql, rufeAn, beendeGespraech, aenderungen }) => {
    const callId = await rufeAn(a);
    await vorspannGesprochen(t, { sql, aenderungen }, callId);
    await verbunden(t, { sql, aenderungen }, callId);
    beendeGespraech(`conv_${callId}`, GESPRAECH);
    await sendeEnde(a, callId);
    await ersterAbrufNachAuflegen(t, { instanzen: [a, b], sql, aenderungen, callId });
    await endeVerarbeitet(t, { sql, aenderungen }, { callId, mindestens: 1 });
    const nachEnde = await zeile(sql, callId);
    assert.notEqual(nachEnde.status, "active");
    const abbruch = await brecheAb(b, callId);
    assert.equal(abbruch.status, HTTP_OK);
    assert.equal((await abbruch.json()).status, nachEnde.status);
    assert.deepEqual(await zeile(sql, callId), nachEnde);
  });
});
