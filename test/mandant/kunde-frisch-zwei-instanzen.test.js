import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store.js";
import { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { starteSelfServiceApp } from "../gemeinsam/self-service-app.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_SERVICE_UNAVAILABLE = 503;
const HTTP_SERVER_ERROR = 500;
const NUMMER_ALT = "+4915100000001";
const NUMMER_NEU = "+4915100000002";
const KUNDE_LESEN_LOG = "[pg] kunde lesen fehlgeschlagen";
const KUNDE_LESEN = /^\s*SELECT\b[\s\S]*\bprivate_number\b/i;
const KUNDENZEILE_SCHREIBEN = /^\s*UPDATE\s+tenant\b/i;
const STAMMDATEN_SQL = `SELECT owner_name, first_name, country, timezone, private_number, newsletter_consent FROM tenant WHERE id = $1`;

function runnerFuer(db, vorQuery = () => {}) {
  const client = {
    query: async (text, params) => {
      await vorQuery(text);
      return db.query(text, params);
    },
    exec: (sql) => db.exec(sql),
  };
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

async function zweiInstanzen(vorQueryB) {
  db.aktuell = await pgliteAlsRolleOhneSuperuser();
  await instanz(runnerFuer(gemeinsam));
  const sub = SUB;
  const tenant = TENANT;
  await gemeinsam.query(
    `INSERT INTO tenant (id, status, idp_subject, country, timezone, private_number, newsletter_consent)
     VALUES ($1, 'active', $2, 'DE', 'Europe/Berlin', $3, true)`,
    [tenant, sub, NUMMER_ALT],
  );
  await einstellungSetzen(tenant, "Hermes");
  const a = await instanz(runnerFuer(gemeinsam));
  const b = await instanz(runnerFuer(gemeinsam, vorQueryB));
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

function fehlerSammeln(t) {
  return t.mock.method(console, "error", () => {});
}

const zeilenText = (aufruf) => aufruf.arguments.map(String).join(" ");
const geloggt = (fehlerausgabe, text) => fehlerausgabe.mock.calls.some((aufruf) => zeilenText(aufruf).includes(text));

test("Kriterium 1: ändert A im Portal eigene Nummer, Newsletter-Zustimmung und Einstellungen, zeigt das Portal auf B ohne Neustart die neuen Werte", async () => {
  const mandant = await zweiInstanzen();
  const { a, b } = mandant;

  await mitPortal(a, mandant, async (app) => {
    assert.equal((await senden(app, "/api/self-service/private-number", { privateNumber: NUMMER_NEU })).status, HTTP_OK);
    assert.equal((await senden(app, "/api/self-service/newsletter-consent", { consent: false })).status, HTTP_OK);
    assert.equal((await senden(app, "/api/self-service/settings", { agentName: "Iris" })).status, HTTP_OK);
  });

  await mitPortal(b, mandant, async (app) => {
    const res = await zustandAbrufen(app);
    assert.equal(res.status, HTTP_OK);
    const antwort = await res.json();
    assert.equal(antwort.privateNumber, "+49…0002");
    assert.equal(antwort.newsletter.consent, false);
    assert.equal(antwort.settings.agentName, "Iris");
  });
});

test("Kriterium 1: setzt A Name, Land und Zeitzone, liefern die Leser auf B beim nächsten Lesen die Werte von A", async () => {
  const { a, b, tenant } = await zweiInstanzen();

  await speicherBereiche(a).mandantProfil.identitaetSetzen(tenant, { firstName: "Ada", lastName: "Lovelace" });
  await a.setTenantGeo(tenant, { country: "US", timezone: "America/New_York" });

  const bereicheB = speicherBereiche(b);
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

test("Kriterium 1: eine Änderung von A ist bestätigt, sobald der Aufruf zurückkehrt, ohne auf die Schreibreihe zu warten", async () => {
  const { a, tenant } = await zweiInstanzen();

  await a.setPrivateNumber(tenant, NUMMER_NEU);
  await a.setTenantGeo(tenant, { timezone: "Europe/Vienna" });
  await a.setNewsletterConsent(tenant, false);
  await speicherBereiche(a).mandantProfil.identitaetSetzen(tenant, { firstName: "Ada", lastName: "Lovelace" });

  assert.deepEqual(await zeile(tenant), {
    owner_name: "Ada Lovelace",
    first_name: "Ada",
    country: "DE",
    timezone: "Europe/Vienna",
    private_number: NUMMER_NEU,
    newsletter_consent: false,
  });
});

test("Kriterium 5b: ändert jemand die Kundenzeile und die Einstellungen direkt per SQL, liefert dieselbe Instanz beim nächsten Lesen die neuen Werte", async () => {
  const mandant = await zweiInstanzen();
  const { a, tenant } = mandant;
  const vorher = await speicherBereiche(a).mandant.tenantContext(tenant);
  assert.equal(vorher.settings.agentName, "Hermes");

  await gemeinsam.query(
    `UPDATE tenant SET owner_name = 'Grace Hopper', first_name = 'Grace', country = 'AT', timezone = 'Europe/Vienna',
       private_number = $2, newsletter_consent = false WHERE id = $1`,
    [tenant, NUMMER_NEU],
  );
  await einstellungSetzen(tenant, "Iris");

  const bereiche = speicherBereiche(a);
  const kontext = await bereiche.mandant.tenantContext(tenant);
  assert.equal(kontext.ownerName, "Grace Hopper");
  assert.equal(kontext.firstName, "Grace");
  assert.equal(kontext.settings.agentName, "Iris");
  assert.deepEqual(await bereiche.mandantProfil.tenantGeo(tenant), { country: "AT" });
  assert.equal((await bereiche.mandant.kunde(tenant)).timezone, "Europe/Vienna");
  assert.equal(await bereiche.konto.tenantPrivateNumber(tenant), NUMMER_NEU);
  assert.equal((await bereiche.newsletter.tenantNewsletterConsent(tenant)).consent, false);
  await mitPortal(a, mandant, async (app) => {
    const antwort = await (await zustandAbrufen(app)).json();
    assert.equal(antwort.privateNumber, "+49…0002");
    assert.equal(antwort.newsletter.consent, false);
    assert.equal(antwort.settings.agentName, "Iris");
  });
});

test("Kriterium 4 (Schutz): A setzt die eigene Nummer, B zugleich die Zeitzone, beide stehen danach in der Kundenzeile", async () => {
  const { a, b, tenant } = await zweiInstanzen();

  await Promise.all([a.setPrivateNumber(tenant, NUMMER_NEU), b.setTenantGeo(tenant, { timezone: "Europe/Vienna" })]);
  await a.drainFlushes();
  await b.drainFlushes();

  const stand = await zeile(tenant);
  assert.equal(stand.private_number, NUMMER_NEU);
  assert.equal(stand.timezone, "Europe/Vienna");
  assert.equal(stand.country, "DE");
});

test("Kriterium 8d: ist die Kundenzeile auf B nicht lesbar, antwortet GET /api/self-service/state mit einem Fehler statt mit Standardwerten", async (t) => {
  const kaputt = { an: false };
  const mandant = await zweiInstanzen((text) => {
    if (kaputt.an && KUNDE_LESEN.test(text)) throw new Error("Datenbank weg");
  });
  fehlerSammeln(t);

  await mitPortal(mandant.b, mandant, async (app) => {
    kaputt.an = true;
    const res = await zustandAbrufen(app);
    kaputt.an = false;

    assert.ok(res.status >= HTTP_SERVER_ERROR, `Status ${res.status}`);
    assert.doesNotMatch(await res.text(), /"agentName"/);
  });
});

test("Kriterium 8d: scheitert das Speichern der eigenen Nummer an der Datenbank, antwortet das Portal 503 und nicht „ungültige Eingabe“", async (t) => {
  const kaputt = { an: false };
  const mandant = await zweiInstanzen((text) => {
    if (kaputt.an && KUNDENZEILE_SCHREIBEN.test(text)) throw new Error("Datenbank weg");
  });
  fehlerSammeln(t);

  await mitPortal(mandant.b, mandant, async (app) => {
    kaputt.an = true;
    const res = await senden(app, "/api/self-service/private-number", { privateNumber: NUMMER_NEU });
    kaputt.an = false;

    assert.equal(res.status, HTTP_SERVICE_UNAVAILABLE);
    assert.deepEqual(await res.json(), { error: "private_number_not_saved" });
  });
  await mandant.b.drainFlushes();
  assert.equal((await zeile(mandant.tenant)).private_number, NUMMER_ALT);
});

test("Kriterium 8d: eine ungültige eigene Nummer bleibt 400 invalid_private_number und ändert die Zeile nicht", async () => {
  const mandant = await zweiInstanzen();

  await mitPortal(mandant.b, mandant, async (app) => {
    const res = await senden(app, "/api/self-service/private-number", { privateNumber: "keine nummer" });

    assert.equal(res.status, HTTP_BAD_REQUEST);
    assert.deepEqual(await res.json(), { error: "invalid_private_number" });
  });
  assert.equal((await zeile(mandant.tenant)).private_number, NUMMER_ALT);
});

test("Kriterium 8d: scheitert das Speichern der Newsletter-Zustimmung an der Datenbank, antwortet das Portal 503", async (t) => {
  const kaputt = { an: false };
  const mandant = await zweiInstanzen((text) => {
    if (kaputt.an && KUNDENZEILE_SCHREIBEN.test(text)) throw new Error("Datenbank weg");
  });
  fehlerSammeln(t);

  await mitPortal(mandant.b, mandant, async (app) => {
    kaputt.an = true;
    const res = await senden(app, "/api/self-service/newsletter-consent", { consent: false });
    kaputt.an = false;

    assert.equal(res.status, HTTP_SERVICE_UNAVAILABLE);
    assert.deepEqual(await res.json(), { error: "newsletter_consent_not_saved" });
  });
  await mandant.b.drainFlushes();
  assert.equal((await zeile(mandant.tenant)).newsletter_consent, true);
});

test("Kriterium 8: ist die Kundenzeile nicht lesbar, liefert der Kundenkontext den Rückfall ohne Namen und mit abgeschalteten Rechten und meldet es im Log", async (t) => {
  const kaputt = { an: false };
  const { b, tenant } = await zweiInstanzen((text) => {
    if (kaputt.an && KUNDE_LESEN.test(text)) throw new Error("Datenbank weg");
  });
  await gemeinsam.query(`UPDATE tenant SET owner_name = 'Ada Lovelace', first_name = 'Ada' WHERE id = $1`, [tenant]);
  await alsMandant(tenant);
  await gemeinsam.query(
    `UPDATE settings SET allow_calendar = true, allow_booking = true, allow_summaries = true, allow_call_memory = true,
       allow_bank_data = true, allow_personal_data = true, allow_research = true
     WHERE tenant_id = $1`,
    [tenant],
  );
  const fehlerausgabe = fehlerSammeln(t);

  kaputt.an = true;
  const kontext = await speicherBereiche(b).mandant.tenantContext(tenant);
  kaputt.an = false;

  assert.equal(kontext.ownerName, "");
  for (const recht of [
    "allowCalendar",
    "allowBooking",
    "allowSummaries",
    "allowCallMemory",
    "allowBankData",
    "allowPersonalData",
    "allowResearch",
  ]) {
    assert.equal(kontext.settings[recht], false, recht);
  }
  assert.ok(geloggt(fehlerausgabe, KUNDE_LESEN_LOG), "Lesefehler wird geloggt");
});
