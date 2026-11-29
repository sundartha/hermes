import { test } from "node:test";
import assert from "node:assert/strict";
import { BOOTSTRAP_TENANT_ID, makePgStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { starteSelfServiceApp } from "../gemeinsam/self-service-app.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { KEINE_SPRACHE_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";

const SECRET = KEINE_SPRACHE_SITZUNGS_GEHEIMNIS;
const SUB = "sub-keine-sprache";
const TENANT_ID = "t_sub-keine-sprache";

function runnerFuer(db) {
  const client = { query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) };
  return { withClient: (fn) => fn(client) };
}

async function instanz(runner) {
  const store = makePgStore(runner);
  await store.init();
  return store;
}

async function mitMandant(db, runner) {
  await instanz(runner);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [TENANT_ID]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject, default_language) VALUES ($1, 'active', $2, 'fr')`, [
    TENANT_ID,
    SUB,
  ]);
  return instanz(runner);
}

const startApp = (store, runner) =>
  starteSelfServiceApp({
    store,
    runner,
    secret: SECRET,
    sub: SUB,
    tenantId: TENANT_ID,
    email: `${SUB}@kunde.de`,
    aktiv: true,
    audit: () => {},
    config: withConfigNamespaces({ paymentEnabled: false, publicUrl: "https://agent.test" }),
    billing: {},
    provision: async () => {},
  });

const post = (app, pfad, body) =>
  abrufMitFrist(`${app.base}${pfad}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: app.cookie },
    body: JSON.stringify(body),
  });

test("Einstellungen kennen kein language: die Standardwerte enthalten es nicht", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const store = await mitMandant(db, runnerFuer(db));
  assert.equal("language" in store.tenantContext(TENANT_ID).settings, false);
});

test("Einstellungen kennen kein language: updateSettings uebernimmt es nicht", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const store = await mitMandant(db, runnerFuer(db));
  const { settings, changed } = store.updateSettings(TENANT_ID, { language: "en", agentName: "Frieda" });
  assert.deepEqual(changed, ["agentName"]);
  assert.equal("language" in settings, false);
});

test("Einstellungen kennen kein language: POST /api/self-service/settings liefert es nicht zurueck", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const runner = runnerFuer(db);
  const store = await mitMandant(db, runner);
  const app = await startApp(store, runner);
  try {
    const antwort = await post(app, "/api/self-service/settings", { language: "en", agentName: "Frieda" });
    assert.equal(antwort.status, 200);
    const settings = await antwort.json();
    assert.equal(settings.agentName, "Frieda");
    assert.equal("language" in settings, false);
    assert.equal(store.tenantLanguage(TENANT_ID), "fr");
  } finally {
    await app.close();
  }
});

test("Mandantensprache folgt nur dem Mandanten, nicht Einstellungen oder Nummer", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const store = await mitMandant(db, runnerFuer(db));
  assert.equal(store.tenantLanguage(TENANT_ID), "fr");
  assert.equal(store.tenantLanguage(BOOTSTRAP_TENANT_ID), "de");
});

test("Mandantensprache ignoriert gespeicherte Spalten settings.language und number.language", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const runner = runnerFuer(db);
  await mitMandant(db, runner);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [TENANT_ID]);
  await db.query(
    `INSERT INTO settings (tenant_id, agent_name, greeting, allow_calendar, allow_booking, allow_summaries, allow_personal_data, allow_bank_data, language)
     VALUES ($1, 'Frieda', 'Hallo', false, false, false, false, false, 'en')
     ON CONFLICT (tenant_id) DO UPDATE SET language = 'en'`,
    [TENANT_ID],
  );
  await db.query(
    `INSERT INTO number (id, tenant_id, e164, provider, status, language) VALUES ('n_sprache', $1, '+4915100000001', 'telnyx', 'active', 'es')`,
    [TENANT_ID],
  );
  const gespeichert = await db.query(
    `SELECT (SELECT language FROM settings WHERE tenant_id = $1) AS einstellung, (SELECT language FROM number WHERE id = 'n_sprache') AS nummer`,
    [TENANT_ID],
  );
  assert.deepEqual(gespeichert.rows[0], { einstellung: "en", nummer: "es" });
  const store = await instanz(runner);
  assert.equal(store.tenantLanguage(TENANT_ID), "fr");
});
