import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { starteAttrappe } from "./attrappen-server.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const KAPPUNGSGRUND = "max-duration-cap";
const HOECHSTDAUER_S = 60;
const BEGINN = "2026-01-01T00:00:00.000Z";
const ENDE_NACH_HOECHSTDAUER = "2026-01-01T00:01:00.000Z";
const ENDE_DER_ANDEREN_INSTANZ = "2026-01-01T00:00:45.000Z";
const ENDE_ABGELEHNT = "Schreiben des Endes abgelehnt";

const OHNE_STOERUNG = "call_kappung_ohne_stoerung";
const ENDE_SCHEITERT = "call_kappung_ende_scheitert";
const ANDERE_INSTANZ_ZUERST = "call_kappung_andere_instanz";

const beinVon = (callId) => `bein_${callId}`;
const auflegePfad = (callId) => `/v2/calls/${beinVon(callId)}/actions/hangup`;

const STOERUNGEN = [
  "UPDATE call SET call_control_id = 'bein_' || id",
  `CREATE FUNCTION ende_scheitert() RETURNS trigger AS $$ BEGIN
    RAISE EXCEPTION '${ENDE_ABGELEHNT}'; END $$ LANGUAGE plpgsql`,
  `CREATE TRIGGER ende_scheitert BEFORE UPDATE ON call FOR EACH ROW
    WHEN (OLD.id = '${ENDE_SCHEITERT}' AND NEW.status IS DISTINCT FROM OLD.status) EXECUTE FUNCTION ende_scheitert()`,
  `CREATE FUNCTION andere_instanz_beendet_zuerst() RETURNS trigger AS $$ BEGIN
    IF pg_trigger_depth() > 1 THEN RETURN NEW; END IF;
    UPDATE call SET status = 'completed', ended_at = '${ENDE_DER_ANDEREN_INSTANZ}' WHERE tenant_id = OLD.tenant_id AND id = OLD.id;
    RETURN NULL; END $$ LANGUAGE plpgsql`,
  `CREATE TRIGGER andere_instanz_beendet_zuerst BEFORE UPDATE ON call FOR EACH ROW
    WHEN (OLD.id = '${ANDERE_INSTANZ_ZUERST}' AND OLD.status = 'active' AND NEW.status <> 'active')
    EXECUTE FUNCTION andere_instanz_beendet_zuerst()`,
].map((text) => ({ text, werte: [] }));

const anbieterPfade = [];
let anbieter;
let srv;

before(async () => {
  anbieter = await starteAttrappe((req, res) => {
    anbieterPfade.push(req.url);
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: { result: "ok" } }));
  });
  srv = await starteHermesAufPglite({
    env: { FRISTEN_TAKT_MS: "40", TELNYX_API_BASE: anbieter.url, TELNYX_API_KEY: "test" },
    seed: seedState({
      calls: [OHNE_STOERUNG, ENDE_SCHEITERT, ANDERE_INSTANZ_ZUERST].map((id) =>
        seedCall({ id, provider: "telnyx", startedAt: BEGINN, answeredAt: BEGINN, maxDurationS: HOECHSTDAUER_S })),
    }),
    vorStart: STOERUNGEN,
  });
});

after(async () => {
  await srv?.stop();
  await anbieter?.close();
});

async function zeileVon(callId) {
  const { rows } = await srv.sql(
    "SELECT status, failure_reason AS grund, ended_at AS ende, billed_at AS abgerechnet FROM call WHERE id = $1",
    [callId],
  );
  return rows[0];
}

const abgerechneteZeile = (t, callId) =>
  srv.warteBis(t, async () => {
    const zeile = await zeileVon(callId);
    return zeile.abgerechnet && zeile;
  });

const beendeteZeile = (t, callId) =>
  srv.warteBis(t, async () => {
    const zeile = await zeileVon(callId);
    return zeile.status !== "active" && zeile;
  });

const auflegungen = (callId) => anbieterPfade.filter((pfad) => pfad === auflegePfad(callId)).length;

test("Max-Dauer-Wache: ohne Stoerung endet der abgelaufene Anruf failed mit max-duration-cap und wird genau einmal aufgelegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { status, grund, ende } = await abgerechneteZeile(t, OHNE_STOERUNG);
  assert.deepEqual({ status, grund, ende }, { status: "failed", grund: KAPPUNGSGRUND, ende: ENDE_NACH_HOECHSTDAUER });
  assert.equal(auflegungen(OHNE_STOERUNG), 1);
});

test("Max-Dauer-Wache: scheitert das Schreiben des Endes, bleibt der Anruf aktiv und max-duration-cap steht trotzdem auf der Zeile", { timeout: ZEITGRENZE_MS }, async (t) => {
  await srv.warteBis(t, () => srv.stdout.includes(`Terminalisierung fehlgeschlagen: ${ENDE_ABGELEHNT}`));
  const { status, grund, ende } = await zeileVon(ENDE_SCHEITERT);
  assert.deepEqual(
    { status, grund, ende },
    { status: "active", grund: KAPPUNGSGRUND, ende: null },
    "der Kappungsgrund steht unabhaengig vom Ende auf der Zeile",
  );
});

test("Max-Dauer-Wache: hat eine andere Instanz den Anruf zuerst beendet, legt die Wache nicht auf und Status und Endezeit bleiben die der anderen Instanz", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { status, ende } = await beendeteZeile(t, ANDERE_INSTANZ_ZUERST);
  await srv.warteBis(t, () => auflegungen(OHNE_STOERUNG) > 0);
  await srv.hintergrund.abwarten();
  assert.equal(auflegungen(ANDERE_INSTANZ_ZUERST), 0, "die Wache legt keinen Anruf auf, den eine andere Instanz schon beendet hat");
  assert.deepEqual({ status, ende }, { status: "completed", ende: ENDE_DER_ANDEREN_INSTANZ });
});
