import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import { test } from "node:test";

import { STRIPE_LESEN_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { BASE_ENV, ROOT, tempDataDir } from "../helpers.js";
import { makePgStoreMitSperre } from "../pg-helpers.js";
import { neuePglite, pgliteSocketServerMitVerbindungen } from "../pglite-helfer.js";

const HTTP_OK = 200;
const HTTP_ERROR = 500;
const SKRIPT_FRIST_MS = 60_000;
const VERBINDUNGEN = 4;
const ALTE_DECKE = 111;
const DECKE_STARTER = 300;
const DECKE_BUSINESS = 900;
const ERSTER = { id: "t_abo_erster", abo: "sub_abo_erster", tarif: "starter" };
const ZWEITER = { id: "t_abo_zweiter", abo: "sub_abo_zweiter", tarif: "business" };

const MANDANT_SQL = `INSERT INTO tenant (id, status, idp_subject, stripe_subscription_id, stripe_plan_slug)
  VALUES ($1, 'suspended', $1, $2, $3)`;
const DECKE_SQL =
  "INSERT INTO tenant_budget (tenant_id, budget_cents, hard_cap_cents) VALUES ($1, $2, $2)";
const DECKE_LESEN_SQL = `SELECT budget_cents::int AS budget_cents, hard_cap_cents::int AS hard_cap_cents
  FROM tenant_budget WHERE tenant_id = $1`;
const ABO_LESEN_SQL = "SELECT stripe_subscription_id AS abo FROM tenant WHERE id = $1";

const stoerungSql = (mandant) => `
  CREATE FUNCTION decke_weg() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN
    IF NEW.tenant_id = TG_ARGV[0] THEN RAISE EXCEPTION 'Datenbank weg'; END IF;
    RETURN NEW;
  END $$;
  CREATE TRIGGER decke_weg BEFORE INSERT ON tenant_budget
    FOR EACH ROW EXECUTE FUNCTION decke_weg('${mandant}');`;
const HEILUNG_SQL = "DROP TRIGGER decke_weg ON tenant_budget";

async function alsMandant(db, mandant, [sql, werte]) {
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [mandant]);
  return (await db.query(sql, werte)).rows;
}

async function datenbank(mandanten) {
  const db = await neuePglite();
  await db.exec(`CREATE ROLE migrations_rolle NOLOGIN NOSUPERUSER NOBYPASSRLS;
    GRANT CREATE ON SCHEMA public TO migrations_rolle;
    SET ROLE migrations_rolle;`);
  await makePgStoreMitSperre({
    withClient: (arbeit) =>
      arbeit({ query: (sql, werte) => db.query(sql, werte), exec: (sql) => db.exec(sql) }),
  }).init();
  for (const { id, abo, tarif } of mandanten) {
    await alsMandant(db, id, [MANDANT_SQL, [id, abo, tarif]]);
    await alsMandant(db, id, [DECKE_SQL, [id, ALTE_DECKE]]);
  }
  return db;
}

async function stripeDienst(t, { status = HTTP_OK, abo = "canceled" } = {}) {
  const anfragen = [];
  const server = http.createServer((anfrage, antwort) => {
    anfragen.push(new URL(anfrage.url, "http://stripe.invalid").pathname);
    antwort.writeHead(status, { "content-type": "application/json" });
    antwort.end(JSON.stringify({ status: abo }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { adresse: `http://127.0.0.1:${server.address().port}`, anfragen };
}

async function abgleichen(db, stripe, argumente = ["--apply"]) {
  const socket = pgliteSocketServerMitVerbindungen(db, VERBINDUNGEN);
  await socket.start();
  const adresse = `postgres://postgres@${socket.getServerConn()}/postgres?sslmode=disable`;
  const kind = spawn(process.execPath, ["scripts/reconcile-stale-subscriptions.js", ...argumente], {
    cwd: ROOT,
    env: kindUmgebung({
      ...BASE_ENV,
      ...pgSpeicherUmgebung(adresse),
      DATA_DIR: tempDataDir(),
      STRIPE_SECRET_KEY: STRIPE_LESEN_SCHLUESSEL,
      STRIPE_API_BASE: stripe.adresse,
      VOICE_TARIFF_DEFAULT_CENTS: "6",
    }),
    timeout: SKRIPT_FRIST_MS,
  });
  let ausgabe = "";
  kind.stdout.on("data", (teil) => (ausgabe += teil));
  kind.stderr.on("data", (teil) => (ausgabe += teil));
  const [code] = await once(kind, "close");
  await socket.stop();
  return { code, ausgabe, zeilen: ausgabe.split("\n") };
}

const decke = async (db, { id }) => alsMandant(db, id, [DECKE_LESEN_SQL, [id]]);
const abo = async (db, { id }) => (await alsMandant(db, id, [ABO_LESEN_SQL, [id]]))[0].abo;
const deckeVon = (cent) => [{ budget_cents: cent, hard_cap_cents: cent }];

function enthaeltZeile(lauf, zeile) {
  assert.ok(lauf.zeilen.includes(zeile), `Zeile fehlt: ${zeile}\n${lauf.ausgabe}`);
}

test("Abgleich: scheitert das Decken-Schreiben, endet das Skript mit 1 und der Mandant behaelt die Abo-Referenz", async (t) => {
  const db = await datenbank([ERSTER]);
  await db.exec(stoerungSql(ERSTER.id));

  const lauf = await abgleichen(db, await stripeDienst(t));

  assert.equal(lauf.code, 1, lauf.ausgabe);
  enthaeltZeile(lauf, "[stale-subs] mode=APPLY scanned=1 cleared=0 alive=0 errors=1");
  enthaeltZeile(lauf, `  skip  ${ERSTER.id} (budget_write_failed)`);
  enthaeltZeile(
    lauf,
    `[stale-subs] Kostendecke nicht geschrieben tenant=${ERSTER.id}: Datenbank weg`,
  );
  assert.equal(await abo(db, ERSTER), ERSTER.abo);
  assert.deepEqual(await decke(db, ERSTER), deckeVon(ALTE_DECKE));
});

test("Abgleich: der naechste Lauf bei gesunder Datenbank schreibt die Decke und entwertet die Referenz", async (t) => {
  const db = await datenbank([ERSTER]);
  const stripe = await stripeDienst(t);
  await db.exec(stoerungSql(ERSTER.id));
  assert.equal((await abgleichen(db, stripe)).code, 1);
  await db.exec(HEILUNG_SQL);

  const lauf = await abgleichen(db, stripe);

  assert.equal(lauf.code, 0, lauf.ausgabe);
  enthaeltZeile(lauf, "[stale-subs] mode=APPLY scanned=1 cleared=1 alive=0 errors=0");
  enthaeltZeile(lauf, `  clear ${ERSTER.id} (stripe=canceled)`);
  assert.deepEqual(await decke(db, ERSTER), deckeVon(DECKE_STARTER));
  assert.equal(await abo(db, ERSTER), null);
});

test("Abgleich: scheitert das Schreiben nur beim ersten Kandidaten, wird der zweite fertig abgeglichen", async (t) => {
  const db = await datenbank([ERSTER, ZWEITER]);
  const stripe = await stripeDienst(t);
  await db.exec(stoerungSql(ERSTER.id));

  const lauf = await abgleichen(db, stripe);

  assert.deepEqual(stripe.anfragen, [
    `/v1/subscriptions/${ERSTER.abo}`,
    `/v1/subscriptions/${ZWEITER.abo}`,
  ]);
  assert.equal(lauf.code, 1, lauf.ausgabe);
  enthaeltZeile(lauf, "[stale-subs] mode=APPLY scanned=2 cleared=1 alive=0 errors=1");
  enthaeltZeile(lauf, `  skip  ${ERSTER.id} (budget_write_failed)`);
  assert.equal(await abo(db, ERSTER), ERSTER.abo);
  assert.equal(await abo(db, ZWEITER), null);
  assert.deepEqual(await decke(db, ZWEITER), deckeVon(DECKE_BUSINESS));
});

test("Abgleich: eine gescheiterte Statusabfrage endet weiter mit 0 und schreibt nichts", async (t) => {
  const db = await datenbank([ERSTER]);

  const lauf = await abgleichen(db, await stripeDienst(t, { status: HTTP_ERROR }));

  assert.equal(lauf.code, 0, lauf.ausgabe);
  enthaeltZeile(lauf, "[stale-subs] mode=APPLY scanned=1 cleared=0 alive=0 errors=1");
  enthaeltZeile(lauf, `  skip  ${ERSTER.id} (lookup_failed)`);
  assert.equal(await abo(db, ERSTER), ERSTER.abo);
  assert.deepEqual(await decke(db, ERSTER), deckeVon(ALTE_DECKE));
});

test("Abgleich: ohne --apply schreibt der Lauf weder Decke noch Referenz", async (t) => {
  const db = await datenbank([ERSTER]);

  const lauf = await abgleichen(db, await stripeDienst(t), []);

  assert.equal(lauf.code, 0, lauf.ausgabe);
  enthaeltZeile(lauf, "[stale-subs] mode=DRY-RUN scanned=1 cleared=1 alive=0 errors=0");
  assert.equal(await abo(db, ERSTER), ERSTER.abo);
  assert.deepEqual(await decke(db, ERSTER), deckeVon(ALTE_DECKE));
});
