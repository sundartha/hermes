import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { POSTGRES_VARIABLE, mitVerbindung } from "../gemeinsam/echtes-postgres.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { makeTelnyxSigner, nowSeconds } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import {
  AUFGABE, FERTIG, ZUSAMMENFASSUNG,
  beideLeitungenAufgelegt, folgenVon, legeVerbundenenAnrufAn, letzteZeile, starteModell, starteTelnyxUndGespraeche, umgebungNachAuflegen, werkzeug,
} from "./gespraech-nach-auflegen.js";
import { postgresAenderungen, starteHermesAufEchtemPostgres } from "./hermes-mit-postgres.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const MS_JE_S = 1_000;
const TAKT_MS = 50;
const ABSTAND_MS = 100;
const ANRUFE = Array.from({ length: 10 }, (_leer, nr) => `call_zwei_instanzen_${nr}_ende`);
const WEITERE_ABFRAGEN = 4;
const ZUSAMMENFASSUNGEN_AN_SQL = `INSERT INTO settings (tenant_id, agent_name, greeting, allow_calendar, allow_booking, allow_summaries, allow_personal_data, allow_bank_data)
  VALUES ($1, 'Hermes', 'Guten Tag', false, false, true, false, false)
  ON CONFLICT (tenant_id) DO UPDATE SET allow_summaries = true`;

async function mitZweiInstanzen(t, lauf) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  const anbieter = await starteTelnyxUndGespraeche();
  t.after(() => anbieter.close());
  const modell = await starteModell();
  t.after(() => modell.close());
  const signer = makeTelnyxSigner();
  const starte = async () => {
    const instanz = await starteHermesAufEchtemPostgres(db.adresse, umgebungNachAuflegen({ anbieter, modell, signer, taktMs: TAKT_MS, pollMs: ABSTAND_MS }));
    t.after(() => instanz.stop());
    return instanz;
  };
  await (await starte()).stop();
  const aenderungen = await postgresAenderungen(t, db.adresse);
  const verwaltung = new URL(process.env[POSTGRES_VARIABLE]);
  verwaltung.pathname = new URL(db.adresse).pathname;
  await mitVerbindung(verwaltung.href, async (verbindung) => {
    const sql = (text, werte) => verbindung.query(text, werte);
    await sql(ZUSAMMENFASSUNGEN_AN_SQL, [BOOTSTRAP_TENANT_ID]);
    const instanzen = [await starte(), await starte()];
    const quellen = [aenderungen, anbieter.ereignisse, modell.ereignisse, ...instanzen.map(({ ereignisse }) => ereignisse)];
    await lauf({ instanzen, sql, anbieter, modell, signer, warte: (bedingung) => warteBis(t, { quellen }, bedingung) });
  });
}

const auflegenAnBeidenInstanzen = ({ instanzen, sql, signer }, anrufe) =>
  Promise.all(
    anrufe.map(async (callId) => {
      const jetztMs = nowSeconds() * MS_JE_S;
      await legeVerbundenenAnrufAn(sql, { callId, tenantId: BOOTSTRAP_TENANT_ID, jetztMs });
      assert.deepEqual(await beideLeitungenAufgelegt(instanzen, { callId, signer, jetztMs }), [HTTP_OK, HTTP_OK]);
    }),
  );

const bisGemeldet = ({ sql, warte }, anrufe) =>
  warte(async () => {
    const folgen = await Promise.all(anrufe.map((callId) => folgenVon(sql, callId)));
    return folgen.every(({ meldungen }) => meldungen.length > 0);
  });

test("arbeiten zwei Instanzen an denselben beendeten Anrufen, wird jedes Gespräch erst bewertet, wenn ElevenLabs es fertig hat, und dann genau einmal", { timeout: ZEITGRENZE_MS }, (t) =>
  mitZweiInstanzen(t, async (welt) => {
    const { instanzen, sql, anbieter, modell, warte } = welt;
    await auflegenAnBeidenInstanzen(welt, ANRUFE);
    const bewertet = () => ANRUFE.filter((callId) => modell.aufrufe(callId).length > 0);
    await warte(() => bewertet().length > 0 || ANRUFE.every((callId) => anbieter.gefragt(callId) >= WEITERE_ABFRAGEN));
    assert.deepEqual(bewertet(), [], "solange ElevenLabs die Gespräche nicht fertig hat, darf keine der beiden Instanzen sie bewerten");

    for (const callId of ANRUFE) anbieter.gespraechIst(callId, FERTIG);
    await bisGemeldet(welt, ANRUFE);
    const spaeter = "call_zwei_instanzen_spaeter_ende";
    anbieter.gespraechIst(spaeter, FERTIG);
    await auflegenAnBeidenInstanzen(welt, [spaeter]);
    await bisGemeldet(welt, [spaeter]);

    for (const [nr, callId] of ANRUFE.entries()) {
      const aufrufe = modell.aufrufe(callId);
      assert.equal(aufrufe.length, 1, `${callId}: genau eine bezahlte Bewertung`);
      assert.ok(aufrufe[0].includes(letzteZeile(callId)), `${callId}: bewertet wird das ganze Gespräch`);
      const { meldungen, aufgaben, zeilen } = await folgenVon(sql, callId);
      assert.deepEqual({ meldungen: meldungen.length, aufgaben, zeilen }, { meldungen: 1, aufgaben: [AUFGABE], zeilen: 0 }, callId);
      const ergebnis = await werkzeug(instanzen[nr % instanzen.length], "get_call_result", { call_id: callId });
      assert.deepEqual([ergebnis.result_pending, ergebnis.result_summary], [false, ZUSAMMENFASSUNG], callId);
    }
  }),
);
