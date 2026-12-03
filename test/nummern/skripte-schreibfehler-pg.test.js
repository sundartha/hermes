import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { BASE_ENV } from "../helpers.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { BOOTSTRAP_TENANT_ID, makePgStoreMitSperre } from "../pg-helpers.js";
import { neuePglite, pgliteSocketServer } from "../pglite-helfer.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ALT = "+17067101188";
const NEU = "+12025550143";
const FRISCH = "+12025550144";
const ANDERER_MANDANT = "skript-mandant";
const NUMMERN = "SELECT e164, provider_agent_phone_number_id AS registrierung FROM number ORDER BY e164";
const MANDANTEN = "SELECT id FROM tenant ORDER BY id";
const EL_ENV = {
  ELEVENLABS_API_KEY: "stub-key",
  ELEVENLABS_AGENT_ID: "agent_stub",
  ELEVENLABS_NUMBER_REGISTRATION_ENABLED: "true",
  TELNYX_SIP_TRUNK_USERNAME: "sip_user",
  TELNYX_SIP_TRUNK_PASSWORD: "sip_pass",
};

async function datenbank({ mitAlt = false } = {}) {
  const db = await neuePglite();
  await db.exec("CREATE ROLE migrations_rolle NOLOGIN NOSUPERUSER NOBYPASSRLS; GRANT CREATE ON SCHEMA public TO migrations_rolle; SET ROLE migrations_rolle;");
  const runner = { withClient: (arbeit) => arbeit({ query: (t, w) => db.query(t, w), exec: (sql) => db.exec(sql) }) };
  await makePgStoreMitSperre(runner).init();
  if (mitAlt) {
    await db.query("SELECT set_config('app.current_tenant', $1, false)", [BOOTSTRAP_TENANT_ID]);
    await db.query("INSERT INTO tenant (id, status, idp_subject, country) VALUES ($1, 'active', $1, 'US') ON CONFLICT (id) DO NOTHING", [BOOTSTRAP_TENANT_ID]);
    await db.query("INSERT INTO number (id, tenant_id, e164, provider, status) VALUES ('num_alt', $1, $2, 'telnyx', 'active')", [BOOTSTRAP_TENANT_ID, ALT]);
  }
  return db;
}

async function schreibenVerbieten(db, tabelle) {
  await db.exec(`CREATE FUNCTION schreiben_verboten() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'schreiben verboten'; END $$;
    CREATE TRIGGER ${tabelle}_gesperrt BEFORE INSERT OR UPDATE ON ${tabelle} FOR EACH ROW EXECUTE FUNCTION schreiben_verboten();`);
}

async function lauf(db, [skript, ...args], zusatz = {}) {
  const server = pgliteSocketServer(db);
  await server.start();
  const adresse = server.getServerConn();
  const kind = spawn(process.execPath, [skript, ...args], {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, ...pgSpeicherUmgebung(`postgres://postgres@${adresse}/postgres?sslmode=disable`), ...zusatz }),
  });
  let ausgabe = "";
  kind.stdout.on("data", (teil) => (ausgabe += teil));
  kind.stderr.on("data", (teil) => (ausgabe += teil));
  const status = await new Promise((fertig) => kind.on("close", fertig));
  await server.stop();
  return { status, ausgabe };
}

async function zeilen(db, tenantId, text) {
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);
  return (await db.query(text)).rows;
}

test("bootstrap-tenant: scheitert das Schreiben der Nummer, endet das Skript mit Status 1 ohne Erfolgsmeldung", async () => {
  const db = await datenbank();
  await schreibenVerbieten(db, "number");
  const ergebnis = await lauf(db, ["scripts/bootstrap-tenant.js", NEU, "telnyx", ANDERER_MANDANT]);
  assert.equal(ergebnis.status, 1, ergebnis.ausgabe);
  assert.doesNotMatch(ergebnis.ausgabe, /eingetragen/);
  assert.deepEqual(await zeilen(db, ANDERER_MANDANT, NUMMERN), []);
});

test("bootstrap-tenant: gelingt das Schreiben, steht der Mandant mit aktiver Nummer in der Datenbank und Status 0", async () => {
  const db = await datenbank();
  const ergebnis = await lauf(db, ["scripts/bootstrap-tenant.js", NEU, "telnyx", ANDERER_MANDANT]);
  assert.equal(ergebnis.status, 0, ergebnis.ausgabe);
  assert.match(ergebnis.ausgabe, /eingetragen/);
  assert.deepEqual(await zeilen(db, ANDERER_MANDANT, NUMMERN), [{ e164: NEU, registrierung: null }]);
});

test("seed-owner-number: scheitert das Schreiben der Nummer, endet das Skript mit Status 1 ohne Erfolgsmeldung", async () => {
  const db = await datenbank({ mitAlt: true });
  await schreibenVerbieten(db, "number");
  const ergebnis = await lauf(db, ["scripts/seed-owner-number.js", NEU, "telnyx"]);
  assert.equal(ergebnis.status, 1, ergebnis.ausgabe);
  assert.doesNotMatch(ergebnis.ausgabe, /eingetragen/);
  assert.deepEqual(await zeilen(db, BOOTSTRAP_TENANT_ID, NUMMERN), [{ e164: ALT, registrierung: null }]);
});

test("seed-owner-number --ersetzt: scheitert das Schreiben des Auftrags, endet das Skript mit Status 1 ohne Erfolgsmeldung", async () => {
  const db = await datenbank({ mitAlt: true });
  await schreibenVerbieten(db, "provisioning_job");
  const ergebnis = await lauf(db, ["scripts/seed-owner-number.js", NEU, "telnyx", "--ersetzt", ALT]);
  assert.equal(ergebnis.status, 1, ergebnis.ausgabe);
  assert.doesNotMatch(ergebnis.ausgabe, /eingetragen/);
});

test("seed-owner-number: gelingt das Schreiben, steht die Nummer in der Datenbank und Status 0", async () => {
  const db = await datenbank({ mitAlt: true });
  const ergebnis = await lauf(db, ["scripts/seed-owner-number.js", FRISCH, "telnyx"]);
  assert.equal(ergebnis.status, 0, ergebnis.ausgabe);
  assert.match(ergebnis.ausgabe, /eingetragen/);
  assert.ok((await zeilen(db, BOOTSTRAP_TENANT_ID, NUMMERN)).some((zeile) => zeile.e164 === FRISCH));
  assert.deepEqual(await zeilen(db, BOOTSTRAP_TENANT_ID, MANDANTEN), [{ id: BOOTSTRAP_TENANT_ID }]);
});

function anbieterAttrappe() {
  const server = http.createServer((anfrage, antwort) => {
    antwort.setHeader("content-type", "application/json");
    antwort.end(JSON.stringify(anfrage.method === "POST" ? { phone_number_id: "phnum_neu" } : []));
  });
  return new Promise((fertig) => server.listen(0, "127.0.0.1", () => fertig(server)));
}

async function elAnlegen(db) {
  const anbieter = await anbieterAttrappe();
  try {
    const { port } = anbieter.address();
    return await lauf(db, ["scripts/el-nummern-registrierung.mjs", "--anlegen", "--ja-wirklich"], {
      ...EL_ENV,
      ELEVENLABS_API_BASE: `http://127.0.0.1:${port}`,
    });
  } finally {
    await new Promise((fertig) => anbieter.close(fertig));
  }
}

test("el-nummern-registrierung --anlegen: scheitert das Speichern der Registrierung, endet das Skript mit Status 1", async () => {
  const db = await datenbank({ mitAlt: true });
  await schreibenVerbieten(db, "number");
  const ergebnis = await elAnlegen(db);
  assert.equal(ergebnis.status, 1, ergebnis.ausgabe);
  assert.match(ergebnis.ausgabe, /FEHLGESCHLAGEN/);
  assert.doesNotMatch(ergebnis.ausgabe, /angelegt=/);
});

test("el-nummern-registrierung --anlegen: gelingt das Speichern, steht die Registrierung in der Datenbank und Status 0", async () => {
  const db = await datenbank({ mitAlt: true });
  const ergebnis = await elAnlegen(db);
  assert.equal(ergebnis.status, 0, ergebnis.ausgabe);
  assert.deepEqual(await zeilen(db, BOOTSTRAP_TENANT_ID, NUMMERN), [{ e164: ALT, registrierung: "phnum_neu" }]);
});
