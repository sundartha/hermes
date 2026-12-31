import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store/eingang.js";
import { anruferImFenster } from "../helpers/eigene-nummer-verbinden.js";
import { makePgStoreMitSperre, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { liestNur, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { starteSelfServiceApp } from "../gemeinsam/self-service-app.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";

const HTTP_OK = 200;
const HTTP_SERVICE_UNAVAILABLE = 503;
const HTTP_SERVER_ERROR = 500;
const NUMMER_ALT = "+4915100000001";
const NUMMER_NEU = "+4915100000002";
const STAMMDATEN_SQL = `SELECT owner_name, first_name, country, timezone, private_number FROM tenant WHERE id = $1`;

function runnerFuer(db) {
  const client = { query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) };
  return { withClient: (fn) => fn(client) };
}

async function instanz(runner) {
  const speicher = makePgStoreMitSperre(runner);
  await speicher.init();
  return speicher;
}

const SUB = "sub-kunde-frisch";
const TENANT = `t_${SUB}`;
const db = { aktuell: null };
const gemeinsam = { query: (text, werte) => db.aktuell.query(text, werte), exec: (sql) => db.aktuell.exec(sql) };

const alsMandant = (tenantId) => gemeinsam.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function einstellungSetzen(tenantId, agentName) {
  await alsMandant(tenantId);
  await gemeinsam.query(
    `INSERT INTO settings (tenant_id, agent_name, greeting, allow_calendar, allow_booking, allow_summaries, allow_personal_data, allow_bank_data)
     VALUES ($1, $2, 'Guten Tag', false, false, true, false, false)
     ON CONFLICT (tenant_id) DO UPDATE SET agent_name = EXCLUDED.agent_name`,
    [tenantId, agentName],
  );
}

async function zweiInstanzen() {
  db.aktuell = await testdatenbankAlsRolleOhneSuperuser();
  await instanz(runnerFuer(gemeinsam));
  const sub = SUB;
  const tenant = TENANT;
  await gemeinsam.query(
    `INSERT INTO tenant (id, status, idp_subject, country, timezone, private_number)
     VALUES ($1, 'active', $2, 'DE', 'Europe/Berlin', $3)`,
    [tenant, sub, NUMMER_ALT],
  );
  await einstellungSetzen(tenant, "Hermes");
  const a = await instanz(runnerFuer(gemeinsam));
  const b = await instanz(runnerFuer(gemeinsam));
  return { a, b, tenant, sub };
}

async function portal(store, { tenant, sub }, audit = () => {}) {
  return starteSelfServiceApp({
    store,
    runner: runnerFuer(gemeinsam),
    secret: WEB_SITZUNGS_GEHEIMNIS,
    sub,
    tenantId: tenant,
    email: `${sub}@kunde.de`,
    aktiv: true,
    audit,
    config: withConfigNamespaces({ paymentEnabled: false, publicUrl: "https://agent.test" }),
    billing: {},
    provision: async () => {},
  });
}

const zustandAbrufen = (app) =>
  abrufMitFrist(`${app.base}/api/self-service/state`, { headers: { Cookie: app.cookie } });

const senden = (app, pfad, body) =>
  abrufMitFrist(`${app.base}${pfad}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: app.cookie },
    body: JSON.stringify(body),
  });

const zeile = async (tenantId) => (await gemeinsam.query(STAMMDATEN_SQL, [tenantId])).rows[0];

async function mitPortal(store, mandant, arbeit) {
  const app = await portal(store, mandant);
  try {
    return await arbeit(app);
  } finally {
    await app.close();
  }
}

test("Kriterium 1: ändert A im Portal eigene Nummer und Einstellungen, zeigt das Portal auf B ohne Neustart die neuen Werte", async () => {
  const mandant = await zweiInstanzen();
  const { a, b } = mandant;
  await mitPortal(b, mandant, async (app) => {
    assert.equal((await (await zustandAbrufen(app)).json()).settings.agentName, "Hermes", "Ausgangslage: B hat den alten Stand schon gelesen");
  });

  await anruferImFenster(a, mandant.tenant, NUMMER_NEU);
  await mitPortal(a, mandant, async (app) => {
    assert.equal((await senden(app, "/api/self-service/private-number/confirm", { privateNumber: NUMMER_NEU })).status, HTTP_OK);
    assert.equal((await senden(app, "/api/self-service/settings", { agentName: "Iris" })).status, HTTP_OK);
  });

  await mitPortal(b, mandant, async (app) => {
    const res = await zustandAbrufen(app);
    assert.equal(res.status, HTTP_OK);
    const antwort = await res.json();
    assert.equal(antwort.privateNumber, "+49 151 ••• 02");
    assert.equal(antwort.settings.agentName, "Iris");
  });
});

test("Kriterium 1: setzt A Name, Land und Zeitzone, liefern die Leser auf B beim nächsten Lesen die Werte von A", async () => {
  const { a, b, tenant } = await zweiInstanzen();
  const bereicheB = speicherBereiche(b);
  assert.equal((await bereicheB.mandant.kunde(tenant)).country, "DE", "Ausgangslage: B hat den Kunden schon gelesen");
  assert.equal((await bereicheB.mandant.tenantContext(tenant)).firstName ?? "", "", "Ausgangslage: B kennt noch keinen Vornamen");

  await speicherBereiche(a).mandantProfil.identitaetSetzen(tenant, { firstName: "Ada", lastName: "Lovelace" });
  await a.setTenantGeo(tenant, { country: "US", timezone: "America/New_York" });

  const kontext = await bereicheB.mandant.tenantContext(tenant);
  assert.equal(kontext.ownerName, "Ada Lovelace");
  assert.equal(kontext.firstName, "Ada");
  assert.equal(kontext.settings.agentName, "Hermes");
  assert.deepEqual(await bereicheB.mandantProfil.tenantGeo(tenant), { country: "US" });
  const kunde = await bereicheB.mandant.kunde(tenant);
  assert.equal(kunde.country, "US");
  assert.equal(kunde.timezone, "America/New_York");
  assert.equal(kunde.ownerName, "Ada Lovelace");
  assert.equal(kunde.privateNumber, NUMMER_ALT);
});

test("Kriterium 4 (Schutz): A bestätigt die eigene Nummer, B zugleich die Zeitzone, beide stehen danach in der Kundenzeile", async () => {
  const { a, b, tenant } = await zweiInstanzen();

  await anruferImFenster(a, tenant, NUMMER_NEU);

  await Promise.all([a.handyBestaetigen(tenant, NUMMER_NEU), b.setTenantGeo(tenant, { timezone: "Europe/Vienna" })]);

  const stand = await zeile(tenant);
  assert.equal(stand.private_number, NUMMER_NEU);
  assert.equal(stand.timezone, "Europe/Vienna");
  assert.equal(stand.country, "DE");
});

test("Kriterium 8d: ist der Kunde auf B nicht lesbar, antwortet GET /api/self-service/state mit einem Fehler statt mit Standardwerten", async (t) => {
  t.mock.method(console, "error", () => {});
  const mandant = await zweiInstanzen();

  await mitPortal(mandant.b, mandant, async (app) => {
    const stoerung = await stoereDatenbank(t, gemeinsam.query, { tabelle: "settings", bei: "lesen", wenn: liestNur("settings") });
    const res = await zustandAbrufen(app);
    await stoerung.beheben();

    assert.equal(res.status, HTTP_SERVER_ERROR);
    assert.doesNotMatch(await res.text(), /"agentName"/);
  });
});

test("Kriterium 8d: scheitert das Speichern der eigenen Nummer an der Datenbank, antwortet das Portal 503, und die alte Nummer bleibt", async (t) => {
  t.mock.method(console, "error", () => {});
  const mandant = await zweiInstanzen();
  await anruferImFenster(mandant.a, mandant.tenant, NUMMER_NEU);

  await mitPortal(mandant.b, mandant, async (app) => {
    const stoerung = await stoereDatenbank(t, gemeinsam.query, { tabelle: "tenant", bei: "UPDATE", wenn: `NEW.private_number = '${NUMMER_NEU}'` });
    const res = await senden(app, "/api/self-service/private-number/confirm", { privateNumber: NUMMER_NEU });
    await stoerung.beheben();

    assert.equal(res.status, HTTP_SERVICE_UNAVAILABLE);
    assert.deepEqual(await res.json(), { error: "private_number_not_saved" });
  });
  assert.equal((await zeile(mandant.tenant)).private_number, NUMMER_ALT);
});
