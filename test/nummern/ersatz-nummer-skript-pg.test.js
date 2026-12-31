import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { BASE_ENV } from "../helpers.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { BOOTSTRAP_TENANT_ID, makePgStoreMitSperre } from "../pg-helpers.js";
import { neueTestdatenbank } from "../testdatenbank.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const FREMD = "fremd-a";
const ALT = "+17067101188";
const NEU = "+12025550143";
const FREMD_ALT = "+12025550177";
const FREMD_NEU = "+12025550178";
const AUFTRAEGE = "SELECT id, tenant_id, kind FROM provisioning_job ORDER BY id";

async function mandantSicht(db, tenantId, text) {
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);
  return (await db.query(text)).rows;
}

async function instanz(db) {
  const store = makePgStoreMitSperre({ withClient: (arbeit) => arbeit({ query: (t, w) => db.query(t, w), exec: (sql) => db.exec(sql) }) });
  await store.init();
  return store;
}

async function aufbau() {
  const db = await neueTestdatenbank();
  await db.exec("CREATE ROLE migrations_rolle NOLOGIN NOSUPERUSER NOBYPASSRLS CREATEROLE; GRANT CREATE ON SCHEMA public TO migrations_rolle; SET ROLE migrations_rolle;");
  await instanz(db);
  for (const [mandant, alt, neu] of [[BOOTSTRAP_TENANT_ID, ALT, NEU], [FREMD, FREMD_ALT, FREMD_NEU]]) {
    await db.query("SELECT set_config('app.current_tenant', $1, false)", [mandant]);
    await db.query("INSERT INTO tenant (id, status, idp_subject, country) VALUES ($1, 'active', $1, 'US') ON CONFLICT (id) DO NOTHING", [mandant]);
    await db.query("INSERT INTO number (id, tenant_id, e164, provider, status) VALUES ($2, $1, $3, 'telnyx', 'active')", [mandant, `num_alt_${mandant}`, alt]);
    await db.query("INSERT INTO number (id, tenant_id, e164, provider, status) VALUES ($2, $1, $3, 'telnyx', 'active')", [mandant, `num_neu_${mandant}`, neu]);
    await db.query("INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key, attempts, created_at) VALUES ($2, $1, $3, 'provision_number', 'done', $4, 1, now())", [mandant, `job_kauf_${mandant}`, `num_alt_${mandant}`, `provision_${mandant}`]);
    await db.query("INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key, attempts, created_at) VALUES ($2, $1, $3, 'number_swap', 'done', $4, 1, now())", [mandant, `job_spur_${mandant}`, `num_neu_${mandant}`, `tausch_num_alt_${mandant}`]);
  }
  return db;
}

async function rueckbau(db) {
  const kind = spawn(process.execPath, ["scripts/seed-owner-number.js", NEU, "telnyx", "--rueckbau", ALT], {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, ...pgSpeicherUmgebung(await db.adresse()) }),
  });
  let ausgabe = "";
  kind.stdout.on("data", (teil) => (ausgabe += teil));
  kind.stderr.on("data", (teil) => (ausgabe += teil));
  const status = await new Promise((fertig) => kind.on("close", fertig));
  return { status, ausgabe };
}

test("rueckbau im pg-Speicher: ein schon laufender Server waehlt danach die alte Nummer, und die Spur bleibt weg", async () => {
  const db = await aufbau();
  const server = await instanz(db);
  assert.equal((await server.aktiveNummerVon(BOOTSTRAP_TENANT_ID)).e164, NEU);
  const lauf = await rueckbau(db);
  assert.equal(lauf.status, 0, lauf.ausgabe);
  assert.equal((await server.aktiveNummerVon(BOOTSTRAP_TENANT_ID)).e164, ALT);
  assert.deepEqual((await mandantSicht(db, BOOTSTRAP_TENANT_ID, AUFTRAEGE)).map(({ id }) => id), [`job_kauf_${BOOTSTRAP_TENANT_ID}`]);
});
