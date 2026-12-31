import assert from "node:assert/strict";
import { before, test } from "node:test";

import { HTTP_OK, HTTP_FORBIDDEN, aufbau, starteServer, rufe, anrufeVon } from "../helpers/ausgehende-sperren.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { jetztMs } from "../../src/utils/zeitquelle.ts";

const HTTP_UNAVAILABLE = 503;
const GRENZE = { timeout: 120_000 };
const NEUE_NUMMER = "+4930555000441";
const ERSATZNUMMER = "+4930555000442";
const AELTERE_NUMMER = "+4930555000443";
const JUENGERE_NUMMER = "+4930555000444";
const ANDERES_ZIEL = "+4915112345679";

const NUMMER_ANLEGEN_SQL = `INSERT INTO number (id, tenant_id, e164, provider, status, provider_agent_phone_number_id, created_at)
  VALUES ($1, $2, $3, 'telnyx', 'active', $1, $4)`;
const NUMMER_FREIGEBEN_SQL =
  "UPDATE number SET status = 'released', e164 = NULL, provider_agent_phone_number_id = NULL WHERE tenant_id = $1";
const AKTIVE_NUMMERN_SQL = "SELECT id FROM number WHERE tenant_id = $1 AND status = 'active'";
const TAUSCH_AUFTRAG_SQL = `INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key, attempts)
  VALUES ('job-tausch', $1, 'num-ersatz', 'number_swap', 'done', $2, 1)`;

const kunde = (name, angaben = {}) => ({ name, tenant: kontingentSaat(), ...angaben });

let srv;

before(async (t) => {
  srv = await starteServer(t, {
    seed: aufbau([kunde("neu", { nr: null }), kunde("frei"), kunde("tausch"), kunde("zwei", { nr: null }), kunde("unlesbar")]),
  });
}, GRENZE);

async function nummerBeimStart(name) {
  const { rows } = await srv.sql(AKTIVE_NUMMERN_SQL, [`t-${name}`]);
  assert.equal(rows.length, 1, "Ausgangslage: der Mandant hat beim Start genau eine aktive Nummer");
  return rows[0].id;
}

const absenderVon = async (name) => (await anrufeVon(srv, name)).map(({ from }) => from);

test("Kriterium 3: eine Nummer, die nach dem Start in der Datenbank aktiviert wurde, ist beim naechsten Anruf der Absender", GRENZE, async () => {
  await srv.sql(NUMMER_ANLEGEN_SQL, ["num-neu", "t-neu", NEUE_NUMMER, "2026-06-01T00:00:00Z"]);

  const antwort = await rufe(srv, "neu");

  assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.body));
  assert.deepEqual(await absenderVon("neu"), [NEUE_NUMMER], "der Anruf geht mit der Nummer aus der Datenbank raus");
});

test("Kriterium 3: ist die Nummer nach dem Start in der Datenbank freigegeben, lehnt der Dienst mit 403 keine_tenant_nummer ab und waehlt nicht", GRENZE, async () => {
  await nummerBeimStart("frei");
  await srv.sql(NUMMER_FREIGEBEN_SQL, ["t-frei"]);

  const antwort = await rufe(srv, "frei");

  assert.equal(antwort.status, HTTP_FORBIDDEN, JSON.stringify(antwort.body));
  assert.equal(antwort.body.reason, "keine_tenant_nummer");
  assert.deepEqual(await anrufeVon(srv, "frei"), [], "kein Anruf angelegt");
});

test("Kriterium 3: nach einem Nummerntausch in der Datenbank geht der Anruf mit der Ersatznummer raus, solange die alte noch aktiv ist", GRENZE, async () => {
  const alte = await nummerBeimStart("tausch");
  await srv.sql(NUMMER_ANLEGEN_SQL, ["num-ersatz", "t-tausch", ERSATZNUMMER, new Date(jetztMs()).toISOString()]);
  await srv.sql(TAUSCH_AUFTRAG_SQL, ["t-tausch", `tausch_${alte}`]);

  const antwort = await rufe(srv, "tausch");

  assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort.body));
  assert.deepEqual(await absenderVon("tausch"), [ERSATZNUMMER], "die Ersatznummer hat Vorrang vor der alten Nummer");
});

test("Kriterium 3: ist die eigene Nummer nicht lesbar, antwortet der Dienst mit 503 gate_error und waehlt nicht", GRENZE, async (t) => {
  await stoereDatenbank(t, srv.sql, { tabelle: "number", bei: "lesen", wenn: "gelesen.tenant_id = 't-unlesbar'" });

  const antwort = await rufe(srv, "unlesbar");

  assert.equal(antwort.status, HTTP_UNAVAILABLE, JSON.stringify(antwort.body));
  assert.equal(antwort.body.reason ?? antwort.body.error, "gate_error");
  assert.deepEqual(await anrufeVon(srv, "unlesbar"), [], "kein Anruf angelegt");
});

test("Kriterium 3: hat der Mandant zwei aktive Nummern ohne Tausch, geht jeder Anruf mit der zuerst angelegten raus", GRENZE, async () => {
  await srv.sql(NUMMER_ANLEGEN_SQL, ["num-a-juenger", "t-zwei", JUENGERE_NUMMER, "2026-06-02T00:00:00Z"]);
  await srv.sql(NUMMER_ANLEGEN_SQL, ["num-b-aelter", "t-zwei", AELTERE_NUMMER, "2026-06-01T00:00:00Z"]);

  const erste = await rufe(srv, "zwei");
  const zweite = await rufe(srv, "zwei", { to: ANDERES_ZIEL });

  assert.equal(erste.status, HTTP_OK, JSON.stringify(erste.body));
  assert.equal(zweite.status, HTTP_OK, JSON.stringify(zweite.body));
  assert.deepEqual(await absenderVon("zwei"), [AELTERE_NUMMER, AELTERE_NUMMER], "jeder Anruf geht mit der zuerst angelegten Nummer raus");
});
