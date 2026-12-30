import assert from "node:assert/strict";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { POSTGRES_VARIABLE, mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { verteilerUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { makeTelnyxSigner, nowSeconds } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import {
  beideLeitungenAufgelegt, folgenVon, legeEingehendenAnrufAn, legeVerbundenenAnrufAn, meldeEndstatus, starteModell, starteTelnyxUndGespraeche, umgebungNachAuflegen,
} from "./gespraech-nach-auflegen.js";
import { postgresAenderungen, starteHermesAufEchtemPostgres } from "./hermes-mit-postgres.js";

const HTTP_OK = 200;
const MS_JE_S = 1_000;
const TAKT_MS = 50;
const ABFRAGE_IM_GESPRAECH_MS = 100;
const ZUSAMMENFASSUNGEN_AN_SQL = `INSERT INTO settings (tenant_id, agent_name, greeting, allow_calendar, allow_booking, allow_summaries, allow_personal_data, allow_bank_data)
  VALUES ($1, 'Hermes', 'Guten Tag', false, false, true, false, false)
  ON CONFLICT (tenant_id) DO UPDATE SET allow_summaries = true`;

export async function mitZweiInstanzen(t, lauf, envJeInstanz = [{}, {}]) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  const anbieter = await starteTelnyxUndGespraeche();
  t.after(() => anbieter.close());
  const modell = await starteModell();
  t.after(() => modell.close());
  const signer = makeTelnyxSigner();
  const starte = async (env) => {
    const instanz = await starteHermesAufEchtemPostgres(db.adresse, {
      ...umgebungNachAuflegen({ anbieter, modell, signer, taktMs: TAKT_MS, pollMs: ABFRAGE_IM_GESPRAECH_MS }),
      ...verteilerUmgebung(),
      ...env,
    });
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
    const instanzen = [await starte(envJeInstanz[0]), await starte(envJeInstanz[1])];
    const quellen = [aenderungen, anbieter.ereignisse, modell.ereignisse, ...instanzen.map(({ ereignisse }) => ereignisse)];
    const welt = {
      instanzen, adresse: db.adresse, sql, anbieter, modell, signer,
      warte: (bedingung) => warteBis(t, { quellen }, bedingung),
      jetztMs: nowSeconds() * MS_JE_S,
      async vergehen(ms) {
        await Promise.all(this.instanzen.map(({ hintergrund }) => hintergrund.abwarten()));
        this.jetztMs += ms;
        const zeitpunkt = new Date(this.jetztMs).toISOString();
        await Promise.all(this.instanzen.map(({ uhr }) => uhr.stellen(zeitpunkt)));
      },
    };
    await welt.vergehen(0);
    await lauf(welt);
  });
}

export const auflegenAnBeidenInstanzen = ({ instanzen, sql, signer, jetztMs }, anrufe) =>
  Promise.all(
    anrufe.map(async (callId) => {
      await legeVerbundenenAnrufAn(sql, { callId, tenantId: BOOTSTRAP_TENANT_ID, jetztMs });
      assert.deepEqual(await beideLeitungenAufgelegt(instanzen, { callId, signer, jetztMs }), [HTTP_OK, HTTP_OK]);
    }),
  );

export const bisGemeldet = ({ sql, warte }, anrufe) =>
  warte(async () => {
    const folgen = await Promise.all(anrufe.map((callId) => folgenVon(sql, callId)));
    return folgen.every(({ meldungen }) => meldungen.length > 0);
  });

export const eingehendAufgelegtAnBeidenInstanzen = ({ instanzen, sql, signer, jetztMs }, anrufe) =>
  Promise.all(
    anrufe.map(async (callId) => {
      await legeEingehendenAnrufAn(sql, { callId, tenantId: BOOTSTRAP_TENANT_ID, jetztMs });
      const antworten = await Promise.all(instanzen.map((instanz) => meldeEndstatus(instanz, { callId, signer, jetztMs })));
      assert.ok(antworten.includes(HTTP_OK), `${callId}: mindestens eine Instanz bestätigt das Ende: ${antworten}`);
      assert.equal(await meldeEndstatus(instanzen[0], { callId, signer, jetztMs }), HTTP_OK, `${callId}: spätestens die nächste Zustellung wird bestätigt`);
    }),
  );
