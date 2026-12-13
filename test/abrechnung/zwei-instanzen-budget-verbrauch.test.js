import assert from "node:assert/strict";
import { test } from "node:test";

import { postgresAenderungen, postgresVorhanden } from "../anrufe/hermes-mit-postgres.js";
import { mitZweiInstanzenMitKostendecke, sendeEnde } from "../anrufe/zwei-instanzen-kernwege-hilfen.js";
import { POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_PAYMENT_REQUIRED = 402;
const TARIF_CENT = 40;
const DECKE_CENT = 80;
const ERSTES_ZIEL = "+4915112399101";
const ZWEITES_ZIEL = "+4915112399102";
const EINMAL = 1;
const GESPRAECH = Object.freeze([
  { role: "agent", message: "Guten Tag, ich rufe wegen des Termins an." },
  { role: "user", message: "Ja, worum geht es genau?" },
]);
const VERBRAUCH_SQL = "SELECT cost_eur * 100 AS cent FROM usage WHERE tenant_id = 'tenant_kernwege'";
const ANRUF_SQL = "SELECT id FROM call WHERE to_e164 = $1";
const ANGENOMMEN_SQL = "SELECT answered_at FROM call WHERE id = $1";
const DATENBANK_SQL = "SELECT current_database() AS datenbank";

async function aenderungenDerDatenbank(t, sql) {
  const [{ datenbank }] = (await sql(DATENBANK_SQL)).rows;
  const adresse = new URL(process.env[POSTGRES_VARIABLE]);
  adresse.pathname = `/${datenbank}`;
  return postgresAenderungen(t, adresse.href);
}

async function verbrauchNachEnde(t, { endeAuf, naechsterAnrufAuf }) {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitZweiInstanzenMitKostendecke(t, { tarifCent: TARIF_CENT, deckeCent: DECKE_CENT }, async (lauf) => {
    const { sql, rufeAn, anbieter } = lauf;
    const aenderungen = await aenderungenDerDatenbank(t, sql);
    assert.equal((await rufeAn(lauf[endeAuf], ERSTES_ZIEL)).status, HTTP_OK);
    const [{ id: callId }] = (await sql(ANRUF_SQL, [ERSTES_ZIEL])).rows;
    await warteBis(t, { quellen: [aenderungen] }, async () => {
      const [anruf] = (await sql(ANGENOMMEN_SQL, [callId])).rows;
      return Boolean(anruf?.answered_at);
    });
    anbieter.beendeGespraech(`conv_${callId}`, GESPRAECH);
    await sendeEnde(lauf[endeAuf], callId);
    await warteBis(t, { quellen: [aenderungen] }, async () => {
      const [verbrauch] = (await sql(VERBRAUCH_SQL)).rows;
      return Number(verbrauch?.cent) > 0;
    });
    const abgelehnt = await rufeAn(lauf[naechsterAnrufAuf], ZWEITES_ZIEL);
    assert.equal(abgelehnt.status, HTTP_PAYMENT_REQUIRED);
    assert.equal(anbieter.starts().length, EINMAL);
  });
}

test("T10 Ende auf B, danach Start auf A: A lehnt mit der Kostendecke ab und der Anbieter wird nur einmal gerufen", { timeout: ZEITGRENZE_MS }, (t) =>
  verbrauchNachEnde(t, { endeAuf: "b", naechsterAnrufAuf: "a" }));

test("T10 Ende auf A, danach Start auf B: B lehnt mit der Kostendecke ab und der Anbieter wird nur einmal gerufen", { timeout: ZEITGRENZE_MS }, (t) =>
  verbrauchNachEnde(t, { endeAuf: "a", naechsterAnrufAuf: "b" }));
