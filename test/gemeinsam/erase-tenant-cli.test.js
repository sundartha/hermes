import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import pg from "pg";
import { ROOT, BASE_ENV } from "../helpers.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { makePgStoreMitSperre } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const SCRIPT = "scripts/erase-tenant.js";
const SPAWN_TIMEOUT_MS = 8000;
const EXIT_REFUSED = 1;
const TRANSCRIPT_SECRET_TEXT = "Mein Geheimnis lautet 12345";
const PRIVATE_NUMBER_SEED = "+4915100000999";
const REFUSED_INVOCATIONS = [[], [BOOTSTRAP_TENANT_ID]];
const ANRUF_ZEIT = "2026-01-01T00:00:00Z";

const MANDANT_SQL = `INSERT INTO tenant (id, status, idp_subject, country, private_number) VALUES ($1, 'active', $1, 'DE', $2)
  ON CONFLICT (id) DO UPDATE SET status = 'active', private_number = EXCLUDED.private_number`;
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164,
  to_e164, goal, started_at, max_duration_s, provider)
  VALUES ($1, $2, $3, 'outbound', 'completed', '+4930555000401', '+4915112345678', 'Testziel', $4, 600, 'telnyx')`;
const SEGMENT_SQL = "INSERT INTO transcript_segment (call_id, tenant_id, role, text, at) VALUES ($1, $2, 'caller', $3, $4)";
const TABELLEN_SQL =
  "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name";

function verwaltungsAdresse(db) {
  const url = new URL(process.env[POSTGRES_VARIABLE]);
  url.pathname = new URL(db.adresse).pathname;
  return url.href;
}

async function mitVerbindung(adresse, arbeit) {
  const verbindung = new pg.Client({ connectionString: adresse });
  await verbindung.connect();
  try {
    return await arbeit(verbindung);
  } finally {
    await verbindung.end();
  }
}

async function seededDatabase(t) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return null;
  await mitVerbindung(db.adresse, async (verbindung) => {
    const runner = { withClient: (arbeit) => arbeit({ query: (text, werte) => verbindung.query(text, werte), exec: (sql) => verbindung.query(sql) }) };
    await makePgStoreMitSperre(runner).init();
    await verbindung.query("SELECT set_config('app.current_tenant', $1, false)", [BOOTSTRAP_TENANT_ID]);
    await verbindung.query(MANDANT_SQL, [BOOTSTRAP_TENANT_ID, PRIVATE_NUMBER_SEED]);
    await verbindung.query(ANRUF_SQL, ["call_erase_1", BOOTSTRAP_TENANT_ID, "tok_call_erase_1", ANRUF_ZEIT]);
    await verbindung.query(SEGMENT_SQL, ["call_erase_1", BOOTSTRAP_TENANT_ID, TRANSCRIPT_SECRET_TEXT, ANRUF_ZEIT]);
  });
  return db;
}

function datenbankInhalt(db) {
  return mitVerbindung(verwaltungsAdresse(db), async (verbindung) => {
    const { rows: tabellen } = await verbindung.query(TABELLEN_SQL);
    const inhalt = {};
    for (const { table_name: tabelle } of tabellen) {
      const { rows } = await verbindung.query(`SELECT t::text AS zeile FROM "${tabelle.replaceAll('"', '""')}" t`);
      inhalt[tabelle] = rows.map(({ zeile }) => zeile).sort();
    }
    return inhalt;
  });
}

function runErase(adresse, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      cwd: ROOT,
      env: kindUmgebung({ ...BASE_ENV, ...pgSpeicherUmgebung(adresse) }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`erase-tenant.js ist nicht rechtzeitig beendet. stdout:\n${stdout}\nstderr:\n${stderr}`));
    }, SPAWN_TIMEOUT_MS);
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

test("LAW-14 (Mechanismus, gruen) - ohne tenantId ODER ohne --confirm: Exit 1, Store byte-identisch", async (t) => {
  for (const args of REFUSED_INVOCATIONS) {
    const db = await seededDatabase(t);
    if (!db) return;
    const before = await datenbankInhalt(db);
    assert.equal(before.call.filter((zeile) => zeile.includes("call_erase_1")).length, 1, "der Abzug vorher enthaelt den angelegten Anruf");
    assert.equal(
      before.transcript_segment.filter((zeile) => zeile.includes("call_erase_1")).length,
      1,
      "der Abzug vorher enthaelt das angelegte Segment",
    );
    assert.ok(
      before.tenant.some((zeile) => zeile.includes(BOOTSTRAP_TENANT_ID)),
      "der Abzug vorher enthaelt den Mandanten",
    );
    const { code, stderr } = await runErase(db.adresse, args);
    assert.equal(code, EXIT_REFUSED, `Invokation ${JSON.stringify(args)} muss fail-closed verweigern`);
    assert.match(stderr, /Aufruf: node scripts\/erase-tenant\.js/);
    assert.deepEqual(await datenbankInhalt(db), before, "verweigerter Aufruf darf den Store nicht anfassen");
  }
});
