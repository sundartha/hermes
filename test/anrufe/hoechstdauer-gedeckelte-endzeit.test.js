import { after, test } from "node:test";
import assert from "node:assert/strict";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { gespraechVerbinden, vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { serverUhrUmgebung, stelleServerUhrVor } from "../helpers/server-uhr.mjs";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const MS_JE_SEKUNDE = 1000;
const SEKUNDEN_JE_MINUTE = 60;
const ZIEL = "+4915112345679";
const KAPPUNGSGRUND = "max-duration-cap";
const KEIN_ABHEBEN_GRUND = "no-answer";
const ELEVENLABS_HOECHSTDAUER_S = 7200;
const MINUTEN_BIS_ZUR_HOECHSTDAUER = ELEVENLABS_HOECHSTDAUER_S / SEKUNDEN_JE_MINUTE;
const KEINE_GESPRAECHSMINUTE = 0;

const ANRUF_SQL = `SELECT status, failure_reason AS "fehlergrund", answered_at AS "abgehoben",
  ended_at AS "ende", billed_at AS "abgerechnet", max_duration_s AS "hoechstdauerS" FROM call WHERE id = $1`;
const GESPRAECHSMINUTEN_SQL =
  "SELECT count(*)::int AS anzahl, coalesce(sum(quantity), 0)::int AS minuten FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'";

const gestartet = [];

after(async () => {
  await Promise.all(gestartet.map((srv) => srv.stop()));
});

async function starteHermes() {
  const srv = await starteHermesAufTestdatenbank({
    env: { ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]), ...serverUhrUmgebung(), FRISTEN_TAKT_MS: "40" },
  });
  gestartet.push(srv);
  return srv;
}

async function rufeAn(srv) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: ZIEL, objective: "Test", opening_sentence: "Es geht um Folgendes: Test." }),
  });
  assert.equal(antwort.status, HTTP_OK);
  return (await antwort.json()).callId;
}

async function anrufZeile(srv, callId) {
  const { rows } = await srv.sql(ANRUF_SQL, [callId]);
  return rows[0];
}

const abgerechneteZeile = (t, srv, callId) =>
  srv.warteBis(t, async () => {
    const zeile = await anrufZeile(srv, callId);
    return zeile?.abgerechnet && zeile;
  });

async function gespraechsminuten(srv, callId) {
  const { rows } = await srv.sql(GESPRAECHSMINUTEN_SQL, [callId]);
  return rows[0];
}

const gedeckelteEndzeit = ({ abgehoben, hoechstdauerS }) =>
  new Date(Date.parse(abgehoben) + Number(hoechstdauerS) * MS_JE_SEKUNDE).toISOString();

test("Max-Dauer-Wache: ein angenommener Anruf des Betreibers ueber seiner Hoechstdauer von 7200 s endet mit Abheben plus Hoechstdauer als Endzeit und dem Kappungsgrund und bucht 120 Minuten ab dem Abheben", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermes();
  try {
    const callId = await rufeAn(srv);
    await gespraechVerbinden(srv, callId, t.signal);
    stelleServerUhrVor(srv);
    const anruf = await abgerechneteZeile(t, srv, callId);
    assert.equal(Number(anruf.hoechstdauerS), ELEVENLABS_HOECHSTDAUER_S, "der Betreiber-Anruf bekommt beim Abheben die Hoechstdauer 7200 s");
    assert.equal(anruf.status, "completed");
    assert.equal(anruf.fehlergrund, KAPPUNGSGRUND);
    assert.equal(
      new Date(anruf.ende).toISOString(),
      gedeckelteEndzeit(anruf),
      "die Endzeit ist Abheben plus Hoechstdauer, nicht die Uhrzeit, zu der die Wache beendet",
    );
    const { minuten } = await gespraechsminuten(srv, callId);
    assert.equal(minuten, MINUTEN_BIS_ZUR_HOECHSTDAUER, "gebucht werden die Minuten ab dem Abheben bis zur Hoechstdauer");
  } finally {
    await srv.stop();
  }
});

test("Max-Dauer-Wache: ein nicht angenommener Anruf hat keine Hoechstdauer und endet als no-answer ohne Gespraechsminute", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermes();
  try {
    const callId = await rufeAn(srv);
    stelleServerUhrVor(srv);
    const anruf = await abgerechneteZeile(t, srv, callId);
    assert.equal(anruf.hoechstdauerS, null, "ohne Abheben wird keine Hoechstdauer gesetzt");
    assert.equal(anruf.abgehoben, null);
    assert.equal(anruf.status, "failed");
    assert.equal(anruf.fehlergrund, KEIN_ABHEBEN_GRUND, "ein nicht angenommener Anruf endet nicht ueber die Max-Dauer-Wache");
    const { anzahl } = await gespraechsminuten(srv, callId);
    assert.equal(anzahl, KEINE_GESPRAECHSMINUTE, "ein nicht angenommener Anruf bucht keine Gespraechsminute");
  } finally {
    await srv.stop();
  }
});
