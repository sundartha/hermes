import assert from "node:assert/strict";
import test from "node:test";

import {
  anrufAnBis,
  hoechstdauerFaellig,
  hoechstdauerGespeichert,
  mandantenAbruf,
  mitHermesAufPostgresMitMandanten,
  neueAnrufe,
  postgresVorhanden,
} from "./hermes-mit-postgres.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const FREMDER_GRUND = "busy";
const FREMDES_ENDE_AT = "2030-01-02T03:04:05.000Z";

const ENV = Object.freeze({ FRISTEN_TAKT_MS: "40", BUDGET_WATCHDOG_INTERVAL_MS: "600000" });
const KUNDE = Object.freeze({ id: "t_ende_grund_a", sub: "ende-grund-a", e164: "+4930555006761" });
const ANDERER = Object.freeze({ id: "t_ende_grund_b", sub: "ende-grund-b", e164: "+4930555006762" });

const NUR_GANZE_ZEILE_SQL = `CREATE FUNCTION nur_ganze_zeile() RETURNS trigger AS $$ BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM set_config('test.ganze_zeile', NEW.id, true);
    RETURN NEW;
  END IF;
  IF current_setting('test.ganze_zeile', true) = NEW.id THEN RETURN NEW; END IF;
  IF OLD.status = 'active' AND NEW.status <> 'active' THEN RETURN NULL; END IF;
  IF NEW.failure_reason IS DISTINCT FROM OLD.failure_reason THEN
    RAISE EXCEPTION 'Schreiben nur des Grunds abgelehnt';
  END IF;
  RETURN NEW; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER nur_ganze_zeile BEFORE INSERT OR UPDATE ON call FOR EACH ROW
  WHEN (current_setting('is_superuser') = 'off') EXECUTE FUNCTION nur_ganze_zeile()`;
const ENDE_ZURUECKHALTEN_SQL = `CREATE FUNCTION ende_zurueckhalten() RETURNS trigger AS $$ BEGIN
  RAISE EXCEPTION 'Ende noch zurueckgehalten'; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER zurueckhalten BEFORE UPDATE ON call FOR EACH ROW
  WHEN (current_setting('is_superuser') = 'off' AND OLD.status = 'active' AND NEW.status <> 'active')
  EXECUTE FUNCTION ende_zurueckhalten()`;
const ENDE_FREIGEBEN_SQL = "DROP TRIGGER zurueckhalten ON call";
const FREMDES_ENDE_SQL = `UPDATE call SET status = 'completed', answered_at = $2, ended_at = $2, failure_reason = $3
  WHERE to_e164 = $1 AND status = 'active'`;
const ENDE_SQL = "SELECT status, failure_reason FROM call WHERE to_e164 = $1";

const gestartet = (anruf) => Boolean(anruf.konversation);
const grundAbgelehnt = (callId) => `Fehlergrund schreiben fehlgeschlagen call=${callId}`;

async function laufenderAnruf({ kunde, sql, warten }, to) {
  assert.equal((await kunde.rufeAn(to)).status, HTTP_OK);
  const anruf = await anrufAnBis(sql, { ziel: to, genug: gestartet, ...warten });
  await hoechstdauerGespeichert(sql, to, warten);
  return anruf;
}

async function angezeigterStatus(kunde, callId) {
  const antwort = await kunde.hole(`/api/calls/${callId}`);
  assert.equal(antwort.status, HTTP_OK);
  return (await antwort.json()).status;
}

async function endeErstDurchDasSpeichern(t, { waehrenddessen = async () => {} } = {}) {
  const { ziel } = neueAnrufe();
  let zeile;
  const mandanten = [KUNDE, ANDERER];
  await mitHermesAufPostgresMitMandanten(t, { env: ENV, mandanten, aenderungen: true }, async ({ srv, sql, aenderungen, warteBis }) => {
    const warten = { t, aenderungen };
    const [kunde, anderer] = [KUNDE, ANDERER].map(({ sub }) => mandantenAbruf(srv, sub));
    const [endet, ausloeser] = [ziel(), ziel()];
    const anruf = await laufenderAnruf({ kunde, sql, warten }, endet);
    await sql(NUR_GANZE_ZEILE_SQL);
    await sql(ENDE_ZURUECKHALTEN_SQL);
    await hoechstdauerFaellig(sql, endet, warten);
    await warteBis(t, async () => (await angezeigterStatus(kunde, anruf.id)) !== "active");
    await warteBis(t, () => srv.stdout.includes(grundAbgelehnt(anruf.id)));
    await waehrenddessen(sql, endet);
    await sql(ENDE_FREIGEBEN_SQL);
    await laufenderAnruf({ kunde: anderer, sql, warten }, ausloeser);
    [zeile] = (await sql(ENDE_SQL, [endet])).rows;
  });
  return zeile;
}

const fremdesEnde = (grund) => async (sql, to) => {
  assert.equal((await sql(FREMDES_ENDE_SQL, [to, FREMDES_ENDE_AT, grund])).rowCount, 1, "die Zeile war noch active");
};

test("Ende traegt den Grund: hat eine andere Instanz den Anruf ohne Grund beendet, haengt das Speichern keinen Grund an", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const zeile = await endeErstDurchDasSpeichern(t, { waehrenddessen: fremdesEnde(null) });
  assert.deepEqual(zeile, { status: "completed", failure_reason: null });
});

test("Ende traegt den Grund: hat eine andere Instanz den Anruf mit einem Grund beendet, behaelt das Speichern ihn", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const zeile = await endeErstDurchDasSpeichern(t, { waehrenddessen: fremdesEnde(FREMDER_GRUND) });
  assert.deepEqual(zeile, { status: "completed", failure_reason: FREMDER_GRUND });
});
