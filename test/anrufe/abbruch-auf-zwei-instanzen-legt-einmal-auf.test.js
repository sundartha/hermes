import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { TELNYX_ABBRUCH_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteAufzeichnendeAttrappe } from "../helpers/aufzeichnende-attrappe.js";
import { BOOTSTRAP_TENANT_ID, warteBis } from "../pg-helpers.js";
import { postgresAenderungen } from "./hermes-mit-postgres.js";
import { mitInstanzenAufEchtemPostgres } from "./instanzen-auf-echtem-postgres.js";

const ZEITGRENZE_MS = 180_000;
const WARTEZEIT_MS = 20_000;
const HTTP_OK = 200;
const GLEICHZEITIGE_ABBRUECHE = 10;
const CENT_JE_EURO = 100;
const AUFLEGEN_ANTWORT = Object.freeze({ status: HTTP_OK, koerper: { data: { result: "ok" } } });
const DATENBANK_SQL = "SELECT current_database() AS name";
const BEIN_SETZEN_SQL = "UPDATE call SET call_control_id = 'cc_' || id WHERE id = ANY($1)";
const KOSTENSTAND_SQL = "SELECT coalesce((SELECT round(cost_eur * 100)::int FROM usage WHERE tenant_id = $1), 0) AS cent";
const BUCHUNGEN_SQL = `SELECT call.id, call.estimated_cost_cents,
    (SELECT count(*)::int FROM usage_event WHERE usage_event.id = 'ue_voice_' || call.id) AS ereignisse,
    (SELECT max(usage_event.cost_cents)::int FROM usage_event WHERE usage_event.id = 'ue_voice_' || call.id) AS ereignis_cent
  FROM call WHERE call.id = ANY($1) ORDER BY call.id`;

const kennungen = (anzahl) => Array.from({ length: anzahl }, (_leer, nr) => `call_doppelabbruch_${nr}`);
const beinVon = (callId) => `cc_${callId}`;
const auflegePfad = (bein) => `/v2/calls/${bein}/actions/hangup`;

async function brecheAb(instanz, callId) {
  const antwort = await abrufMitFrist(
    `${instanz.localUrl}/api/calls/${callId}/cancel`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
    { wartezeitMs: WARTEZEIT_MS },
  );
  assert.equal(antwort.status, HTTP_OK, `Abbruch von ${callId} antwortet mit 200`);
}

const kostenstandCent = async (sql) => (await sql(KOSTENSTAND_SQL, [BOOTSTRAP_TENANT_ID])).rows[0].cent;

async function alleGebucht(t, sql, anrufe) {
  const [{ name }] = (await sql(DATENBANK_SQL)).rows;
  const aenderungen = await postgresAenderungen(t, `postgres:///${name}`);
  return warteBis(t, { quellen: [aenderungen] }, async () => {
    const { rows } = await sql(BUCHUNGEN_SQL, [anrufe]);
    return rows.every((zeile) => zeile.ereignisse > 0 && zeile.estimated_cost_cents !== null) && rows;
  });
}

const auflegenJeBein = (anfragen) =>
  anfragen
    .map(({ pfad }) => pfad)
    .filter((pfad) => pfad.endsWith("/actions/hangup"))
    .reduce((zaehler, pfad) => zaehler.set(pfad, (zaehler.get(pfad) ?? 0) + 1), new Map());

test(
  "7219-K3: brechen zwei Instanzen denselben aktiven Anruf gleichzeitig ab, legt der Anbieter jedes Bein genau einmal auf und der Anruf wird genau einmal gebucht",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const anbieter = await starteAufzeichnendeAttrappe(() => AUFLEGEN_ANTWORT);
    t.after(() => anbieter.schliesse());
    const anrufe = kennungen(GLEICHZEITIGE_ABBRUECHE);
    const env = {
      TELNYX_API_KEY: TELNYX_ABBRUCH_SCHLUESSEL,
      TELNYX_CONNECTION_ID: "conn_doppelabbruch",
      TELNYX_ACCOUNT_SID: "acct_doppelabbruch",
      TELNYX_API_BASE: anbieter.url,
    };
    await mitInstanzenAufEchtemPostgres(t, { anrufe, env }, async ({ instanzen, sql }) => {
      const [a, b] = instanzen;
      assert.equal((await sql(BEIN_SETZEN_SQL, [anrufe])).rowCount, anrufe.length, "jeder Anruf hat ein Bein beim Anbieter");
      const kostenVorher = await kostenstandCent(sql);
      await Promise.all(anrufe.map((callId) => Promise.all([brecheAb(a, callId), brecheAb(b, callId)])));
      const buchungen = await alleGebucht(t, sql, anrufe);
      const auflegen = auflegenJeBein(anbieter.anfragen);
      for (const callId of anrufe) {
        assert.equal(
          auflegen.get(auflegePfad(beinVon(callId))),
          1,
          `${callId}: der Anbieter bekommt fuer das Bein genau einen Auflegeaufruf, auch wenn beide Instanzen abbrechen`,
        );
      }
      assert.equal(auflegen.size, anrufe.length, "es wird kein fremdes Bein aufgelegt");
      for (const zeile of buchungen) {
        assert.equal(zeile.ereignisse, 1, `${zeile.id}: genau eine Buchung ue_voice_${zeile.id}`);
        assert.equal(zeile.estimated_cost_cents, zeile.ereignis_cent, `${zeile.id}: gebuchte Kosten gleich Anrufkosten`);
      }
      const anrufkosten = buchungen.reduce((summe, zeile) => summe + zeile.estimated_cost_cents, 0);
      assert.equal(
        (await kostenstandCent(sql)) - kostenVorher,
        anrufkosten,
        `der Kostenstand steigt je Anruf genau einmal um die Anrufkosten (${anrufkosten / CENT_JE_EURO} EUR)`,
      );
    });
  },
);
