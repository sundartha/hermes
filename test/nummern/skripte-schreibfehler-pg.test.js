import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { skriptLaufGegenTestdatenbank } from "../gemeinsam/skript-lauf-pg.js";
import { BOOTSTRAP_TENANT_ID, makePgStoreMitSperre } from "../pg-helpers.js";
import { neueTestdatenbank } from "../testdatenbank.js";

const ALT = "+17067101188";
const NEU = "+12025550143";
const FRISCH = "+12025550144";
const ANDERER_MANDANT = "skript-mandant";
const NUMMERN = "SELECT e164, provider_agent_phone_number_id AS registrierung FROM number ORDER BY e164";
const MANDANTEN = "SELECT id FROM tenant ORDER BY id";
const MANDANT_MIT_STUFE = `SELECT status, kyc_level FROM tenant WHERE id = '${ANDERER_MANDANT}'`;
const EL_ENV = {
  ELEVENLABS_API_KEY: "stub-key",
  ELEVENLABS_AGENT_ID: "agent_stub",
  ELEVENLABS_NUMBER_REGISTRATION_ENABLED: "true",
  TELNYX_SIP_TRUNK_USERNAME: "sip_user",
  TELNYX_SIP_TRUNK_PASSWORD: "sip_pass",
};

async function datenbank({ mitAlt = false } = {}) {
  const db = await neueTestdatenbank();
  await db.exec("CREATE ROLE migrations_rolle NOLOGIN NOSUPERUSER NOBYPASSRLS CREATEROLE; GRANT CREATE ON SCHEMA public TO migrations_rolle; SET ROLE migrations_rolle;");
  const runner = { withClient: (arbeit) => arbeit({ query: (t, w) => db.query(t, w), exec: (sql) => db.exec(sql) }) };
  await makePgStoreMitSperre(runner).init();
  if (mitAlt) {
    await db.query("SELECT set_config('app.current_tenant', $1, false)", [BOOTSTRAP_TENANT_ID]);
    await db.query("INSERT INTO tenant (id, status, idp_subject, country) VALUES ($1, 'active', $1, 'US') ON CONFLICT (id) DO NOTHING", [BOOTSTRAP_TENANT_ID]);
    await db.query("INSERT INTO number (id, tenant_id, e164, provider, status) VALUES ('num_alt', $1, $2, 'telnyx', 'active')", [BOOTSTRAP_TENANT_ID, ALT]);
  }
  return db;
}

async function schreibenVerbieten(db, tabelle, bedingung = "") {
  await db.exec(`CREATE FUNCTION schreiben_verboten() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'schreiben verboten'; END $$;
    CREATE TRIGGER ${tabelle}_gesperrt BEFORE INSERT OR UPDATE ON ${tabelle} FOR EACH ROW ${bedingung} EXECUTE FUNCTION schreiben_verboten();`);
}

const lauf = skriptLaufGegenTestdatenbank;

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
  assert.deepEqual(await zeilen(db, ANDERER_MANDANT, MANDANT_MIT_STUFE), [], "der neue Mandant bleibt nicht allein zurueck");
});

test("bootstrap-tenant: gelingt das Schreiben, steht der Mandant mit aktiver Nummer in der Datenbank und Status 0", async () => {
  const db = await datenbank();
  const ergebnis = await lauf(db, ["scripts/bootstrap-tenant.js", NEU, "telnyx", ANDERER_MANDANT]);
  assert.equal(ergebnis.status, 0, ergebnis.ausgabe);
  assert.match(ergebnis.ausgabe, /eingetragen/);
  assert.deepEqual(await zeilen(db, ANDERER_MANDANT, NUMMERN), [{ e164: NEU, registrierung: null }]);
});

test("bootstrap-tenant: ein fremder Mandant wird aktiv und ohne KYC-Stufe angelegt, seine Nummer ohne Trennzeichen", async () => {
  const db = await datenbank();
  const ergebnis = await lauf(db, ["scripts/bootstrap-tenant.js", "+49 151-1234 567", "telnyx", ANDERER_MANDANT]);
  assert.equal(ergebnis.status, 0, ergebnis.ausgabe);
  assert.deepEqual(await zeilen(db, ANDERER_MANDANT, MANDANT_MIT_STUFE), [{ status: "active", kyc_level: null }]);
  assert.deepEqual(await zeilen(db, ANDERER_MANDANT, NUMMERN), [{ e164: "+491511234567", registrierung: null }]);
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
  assert.deepEqual(await zeilen(db, BOOTSTRAP_TENANT_ID, NUMMERN), [{ e164: ALT, registrierung: null }], "auch die neue Nummer ist nicht eingetragen");
});

test("seed-owner-number: gelingt das Schreiben, steht die Nummer in der Datenbank und Status 0", async () => {
  const db = await datenbank({ mitAlt: true });
  const ergebnis = await lauf(db, ["scripts/seed-owner-number.js", FRISCH, "telnyx"]);
  assert.equal(ergebnis.status, 0, ergebnis.ausgabe);
  assert.match(ergebnis.ausgabe, /eingetragen/);
  assert.ok((await zeilen(db, BOOTSTRAP_TENANT_ID, NUMMERN)).some((zeile) => zeile.e164 === FRISCH));
  assert.deepEqual(await zeilen(db, BOOTSTRAP_TENANT_ID, MANDANTEN), [{ id: BOOTSTRAP_TENANT_ID }]);
});

function anbieterAttrappe(beimAnlegen) {
  const angelegt = [];
  const server = http.createServer(async (anfrage, antwort) => {
    antwort.setHeader("content-type", "application/json");
    if (anfrage.method !== "POST") return antwort.end("[]");
    const teile = [];
    for await (const teil of anfrage) teile.push(teil);
    angelegt.push(JSON.parse(Buffer.concat(teile)).phone_number);
    await beimAnlegen?.();
    return antwort.end(JSON.stringify({ phone_number_id: "phnum_neu" }));
  });
  return new Promise((fertig) => server.listen(0, "127.0.0.1", () => fertig({ server, angelegt })));
}

async function elAnlegen(db, beimAnlegen) {
  const { server, angelegt } = await anbieterAttrappe(beimAnlegen);
  try {
    const { port } = server.address();
    const ergebnis = await lauf(db, ["scripts/el-nummern-registrierung.mjs", "--anlegen", "--ja-wirklich"], {
      ...EL_ENV,
      ELEVENLABS_API_BASE: `http://127.0.0.1:${port}`,
    });
    return { ...ergebnis, angelegt };
  } finally {
    await new Promise((fertig) => server.close(fertig));
  }
}

const alsAndereInstanz = (db, tenantId, text) => () =>
  db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
    await tx.query(text);
  });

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

test("el-nummern-registrierung --anlegen: traegt eine andere Instanz waehrend des Anbieter-Aufrufs eine Kennung ein, bleibt sie stehen", async () => {
  const db = await datenbank({ mitAlt: true });
  const ergebnis = await elAnlegen(
    db,
    alsAndereInstanz(db, BOOTSTRAP_TENANT_ID, "UPDATE number SET provider_agent_phone_number_id = 'phnum_andere' WHERE id = 'num_alt'"),
  );
  assert.deepEqual(await zeilen(db, BOOTSTRAP_TENANT_ID, NUMMERN), [{ e164: ALT, registrierung: "phnum_andere" }]);
  assert.deepEqual(ergebnis.angelegt, [ALT], "genau ein Anlege-Versuch beim Anbieter");
  assert.equal(ergebnis.status, 0, ergebnis.ausgabe);
});

test("el-nummern-registrierung --anlegen: gibt es die Nummer beim Schreiben nicht mehr, meldet das Skript den Fehlschlag und Status 1", async () => {
  const db = await datenbank({ mitAlt: true });
  const ergebnis = await elAnlegen(db, alsAndereInstanz(db, BOOTSTRAP_TENANT_ID, "DELETE FROM number WHERE id = 'num_alt'"));
  assert.equal(ergebnis.status, 1, ergebnis.ausgabe);
  assert.match(ergebnis.ausgabe, /number=num_alt FEHLGESCHLAGEN/);
  assert.deepEqual(await zeilen(db, BOOTSTRAP_TENANT_ID, NUMMERN), []);
});

test("el-nummern-registrierung --anlegen: scheitert eine Nummer, wird die Nummer eines anderen Mandanten trotzdem registriert, und das Skript endet mit Status 1", async () => {
  const db = await datenbank({ mitAlt: true });
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [ANDERER_MANDANT]);
  await db.query("INSERT INTO tenant (id, status, country) VALUES ($1, 'active', 'US')", [ANDERER_MANDANT]);
  await db.query("INSERT INTO number (id, tenant_id, e164, provider, status) VALUES ('num_anderer', $1, $2, 'telnyx', 'active')", [ANDERER_MANDANT, FRISCH]);
  await schreibenVerbieten(db, "number", "WHEN (NEW.id = 'num_alt')");
  const ergebnis = await elAnlegen(db);
  assert.equal(ergebnis.status, 1, ergebnis.ausgabe);
  assert.match(ergebnis.ausgabe, /number=num_alt FEHLGESCHLAGEN/);
  assert.match(ergebnis.ausgabe, /1 von 2 angelegt/);
  assert.deepEqual(await zeilen(db, ANDERER_MANDANT, NUMMERN), [{ e164: FRISCH, registrierung: "phnum_neu" }]);
  assert.deepEqual(await zeilen(db, BOOTSTRAP_TENANT_ID, NUMMERN), [{ e164: ALT, registrierung: null }]);
});
