import { after, test } from "node:test";
import assert from "node:assert/strict";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { serverUhrUmgebung, stelleServerUhrVor } from "../helpers/server-uhr.mjs";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const MS_JE_SEKUNDE = 1000;
const ZIEL = "+4915112345679";
const KAPPUNGSGRUND = "max-duration-cap";
const KEINE_GESPRAECHSMINUTE = 0;

const ANRUF_SQL = `SELECT status, failure_reason AS "fehlergrund", started_at AS "beginn",
  ended_at AS "ende", billed_at AS "abgerechnet", max_duration_s AS "hoechstdauerS" FROM call WHERE id = $1`;
const GESPRAECHSMINUTEN_SQL = "SELECT count(*)::int AS anzahl FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'";

const gestartet = [];

after(async () => {
  await Promise.all(gestartet.map((srv) => srv.stop()));
});

async function starteHermes() {
  const srv = await starteHermesAufPglite({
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

const gedeckelteEndzeit = ({ beginn, hoechstdauerS }) =>
  new Date(Date.parse(beginn) + Number(hoechstdauerS) * MS_JE_SEKUNDE).toISOString();

test("Max-Dauer-Wache: ein laufender, nicht angenommener Anruf ueber seiner Hoechstdauer endet mit Beginn plus Hoechstdauer als Endzeit und dem Kappungsgrund, abgerechnet ohne Gespraechsminute", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermes();
  try {
    const callId = await rufeAn(srv);
    stelleServerUhrVor(srv);
    const anruf = await srv.warteBis(t, async () => {
      const zeile = await anrufZeile(srv, callId);
      return zeile?.abgerechnet && zeile;
    });
    assert.equal(anruf.status, "completed");
    assert.equal(anruf.fehlergrund, KAPPUNGSGRUND);
    assert.equal(
      new Date(anruf.ende).toISOString(),
      gedeckelteEndzeit(anruf),
      "die Endzeit ist Beginn plus Hoechstdauer, nicht die Uhrzeit, zu der die Wache beendet",
    );
    const { rows } = await srv.sql(GESPRAECHSMINUTEN_SQL, [callId]);
    assert.equal(rows[0].anzahl, KEINE_GESPRAECHSMINUTE, "ein nicht angenommener Anruf bucht keine Gespraechsminute");
  } finally {
    await srv.stop();
  }
});
