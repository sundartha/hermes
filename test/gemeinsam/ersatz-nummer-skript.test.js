import assert from "node:assert/strict";
import path from "node:path";
import { EventEmitter } from "node:events";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";

import { BASE_ENV, startIdp, startServer, mcpPost, toolCall, readToolResult } from "../helpers.js";
import { kindUmgebung } from "./kind-umgebung.mjs";
import { pgSpeicherUmgebung } from "./pg-start-umgebung.js";
import { POSTGRES_VARIABLE } from "./postgres-datenbank.js";
import { skriptLauf } from "./skript-lauf.js";
import { sperrAenderungen } from "./sperr-aenderungen.js";
import { echteDatenbankMitRolle } from "./test-rolle.js";
import { makePgStoreMitSperre, warteBis } from "../pg-helpers.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ALT = "+17067101188";
const NEU = "+12025550143";
const OWNER_SUB = "owner-sub-1";
const FREMD = "+12025550177";
const FREMD_MANDANT = "fremd-a";
const ZEITGRENZE_MS = 120_000;
const GLEICHZEITIGE_FAELLE = 12;

const NUMMERN_SQL = "SELECT id, e164, tenant_id, provider, status FROM number ORDER BY created_at, id";
const AUFTRAEGE_SQL = "SELECT id, kind, number_id, idempotency_key, tenant_id, status FROM provisioning_job ORDER BY created_at, id";
const TABELLEN_SQL =
  "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name";
const MANDANT_SQL = `INSERT INTO tenant (id, status, idp_subject, country) VALUES ($1, 'active', $1, 'US') ON CONFLICT (id) DO NOTHING`;
const NUMMER_SQL = "INSERT INTO number (id, tenant_id, e164, provider, status) VALUES ($1, $2, $3, $4, $5)";
const AUFTRAG_SQL = `INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key, attempts, created_at)
  VALUES ($1, $2, $3, $4, 'done', $5, 1, now())`;
const STATUS_SQL = "UPDATE number SET status = $2 WHERE id = $1";
const RUFNUMMER_FREIGEBEN_SQL = "UPDATE number SET status = 'released' WHERE e164 = $1";
const SPERREN_SQL = ["tenant", "number", "provisioning_job"].map((tabelle) => `SELECT id FROM ${tabelle} FOR UPDATE`);

function verwaltungsAdresse(db) {
  const url = new URL(process.env[POSTGRES_VARIABLE]);
  url.pathname = new URL(db.adresse).pathname;
  return url.href;
}

async function sql(db, text, werte = []) {
  const verbindung = new pg.Client({ connectionString: verwaltungsAdresse(db) });
  await verbindung.connect();
  try {
    return (await verbindung.query(text, werte)).rows;
  } finally {
    await verbindung.end();
  }
}

function skript(db, ...argumente) {
  return skriptLauf("seed-owner-number.js", [process.execPath, "scripts/seed-owner-number.js", ...argumente], {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, ...pgSpeicherUmgebung(db.adresse) }),
  });
}

async function gewaehlteNummer(db) {
  const idp = await startIdp();
  const srv = await startServer({
    env: {
      ...pgSpeicherUmgebung(db.adresse),
      MCP_AUTH: "oauth",
      OAUTH_ISSUER_URL: idp.issuer,
      MULTI_TENANT: "true",
      OWNER_IDP_SUBJECT: OWNER_SUB,
    },
  });
  try {
    const token = await idp.sign({ sub: OWNER_SUB, email: "owner@team.test" });
    const res = await mcpPost(`${srv.localUrl}/mcp`, token, toolCall("get_agent_number", { language: "en" }));
    return (await readToolResult(res)).structuredContent.number;
  } finally {
    await srv.stop();
    await idp.close();
  }
}

async function zustand(db) {
  const nummern = await sql(db, NUMMERN_SQL);
  const auftraege = await sql(db, AUFTRAEGE_SQL);
  return {
    numbers: nummern.map((zeile) => ({ id: zeile.id, e164: zeile.e164, tenantId: zeile.tenant_id, provider: zeile.provider, status: zeile.status })),
    provisioningJobs: auftraege.map((zeile) => ({
      id: zeile.id,
      kind: zeile.kind,
      numberId: zeile.number_id,
      idempotencyKey: zeile.idempotency_key,
      tenantId: zeile.tenant_id,
      status: zeile.status,
    })),
  };
}

async function datenbankInhalt(db) {
  const inhalt = {};
  for (const { table_name: tabelle } of await sql(db, TABELLEN_SQL)) {
    const zeilen = await sql(db, `SELECT t::text AS zeile FROM "${tabelle.replaceAll('"', '""')}" t`);
    inhalt[tabelle] = zeilen.map(({ zeile }) => zeile).sort();
  }
  return inhalt;
}

const nummerEintragen = (db, { id, tenantId, e164, status = "active" }) => sql(db, NUMMER_SQL, [id, tenantId, e164, "telnyx", status]);
const auftragEintragen = (db, { id, tenantId, numberId, kind, idempotencyKey }) =>
  sql(db, AUFTRAG_SQL, [id, tenantId, numberId, kind, idempotencyKey]);

async function fremderMandant(db) {
  await sql(db, MANDANT_SQL, [FREMD_MANDANT]);
}

function tauschSpuren(state) {
  return state.provisioningJobs.filter((job) => job.kind === "number_swap");
}

async function leereDatenbank(t) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return null;
  const verbindung = new pg.Client({ connectionString: db.adresse });
  await verbindung.connect();
  try {
    const runner = { withClient: (arbeit) => arbeit({ query: (text, werte) => verbindung.query(text, werte), exec: (befehl) => verbindung.query(befehl) }) };
    await makePgStoreMitSperre(runner).init();
  } finally {
    await verbindung.end();
  }
  return db;
}

async function mitAlterNummer(t) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return null;
  assert.equal((await skript(db, ALT, "telnyx")).status, 0);
  return db;
}

async function mitErsatz(t) {
  const db = await mitAlterNummer(t);
  if (!db) return null;
  assert.equal((await skript(db, NEU, "telnyx", "--ersetzt", ALT)).status, 0);
  return db;
}

async function waehrendAndererAenderung(t, db, { laeufe, aenderung }) {
  const sperren = await sperrAenderungen(t, db.adresse);
  const beendet = new EventEmitter();
  let fertige = 0;
  const andere = new pg.Client({ connectionString: verwaltungsAdresse(db) });
  await andere.connect();
  try {
    await andere.query("BEGIN");
    for (const anweisung of SPERREN_SQL) await andere.query(anweisung);
    const ergebnisse = Promise.all(
      laeufe.map((argumente) =>
        skript(db, ...argumente).finally(() => {
          fertige += 1;
          beendet.emit("aenderung");
        }),
      ),
    );
    ergebnisse.catch(() => {});
    await warteBis(t, { quellen: [sperren, beendet] }, async () => {
      const { sitzungen } = await sperren.lesen();
      return fertige > 0 || sitzungen.filter(({ wartet }) => wartet).length === laeufe.length;
    });
    assert.equal(fertige, 0, "das Skript wartet auf die laufende Aenderung");
    if (aenderung) await andere.query(...aenderung);
    await andere.query("COMMIT");
    return await ergebnisse;
  } finally {
    await andere.end();
  }
}

function gleichzeitig() {
  test("ersatz: wird die alte Nummer freigegeben, waehrend das Skript laeuft, bricht es mit Grund ab und traegt weder Nummer noch Spur ein", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitAlterNummer(t);
    if (!db) return;
    const [lauf] = await waehrendAndererAenderung(t, db, {
      laeufe: [[NEU, "telnyx", "--ersetzt", ALT]],
      aenderung: [RUFNUMMER_FREIGEBEN_SQL, [ALT]],
    });
    const { numbers, provisioningJobs } = await zustand(db);
    assert.deepEqual(numbers.map(({ e164, status }) => ({ e164, status })), [{ e164: ALT, status: "released" }]);
    assert.deepEqual(provisioningJobs, []);
    assert.equal(lauf.status, 1, lauf.stdout);
    assert.match(lauf.stderr, /alte_nummer_nicht_aktiv/);
  });

  test("ersatz: ersetzen zwei Laeufe dieselbe alte Nummer gleichzeitig durch verschiedene neue, gewinnt einer, der andere nennt den Grund und traegt nichts ein", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitAlterNummer(t);
    if (!db) return;
    const neue = [NEU, FREMD];
    const laeufe = await waehrendAndererAenderung(t, db, { laeufe: neue.map((e164) => [e164, "telnyx", "--ersetzt", ALT]) });
    assert.deepEqual(laeufe.map(({ status }) => status).sort(), [0, 1]);
    const gewinner = laeufe.findIndex(({ status }) => status === 0);
    assert.match(laeufe[1 - gewinner].stderr, /andere_ersatz_spur/);
    const state = await zustand(db);
    assert.deepEqual(state.numbers.map(({ e164 }) => e164).sort(), [ALT, neue[gewinner]].sort());
    assert.deepEqual(tauschSpuren(state).map(({ numberId }) => numberId), [state.numbers.find(({ e164 }) => e164 === neue[gewinner]).id]);
  });

  test("ersatz: laeuft derselbe Ersatz zweimal gleichzeitig, melden beide Erfolg und es gibt eine neue Nummer mit einer Spur", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitAlterNummer(t);
    if (!db) return;
    const argumente = [NEU, "telnyx", "--ersetzt", ALT];
    const laeufe = await waehrendAndererAenderung(t, db, { laeufe: [argumente, argumente] });
    assert.deepEqual(laeufe.map(({ status }) => status), [0, 0], laeufe.map(({ stderr }) => stderr).join(""));
    const state = await zustand(db);
    assert.deepEqual(state.numbers.map(({ e164 }) => e164).sort(), [ALT, NEU].sort());
    assert.equal(tauschSpuren(state).length, 1);
  });

  test("rueckbau: wird die alte Nummer freigegeben, waehrend das Skript laeuft, bricht es mit Grund ab und die Spur bleibt", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitErsatz(t);
    if (!db) return;
    const spuren = tauschSpuren(await zustand(db));
    const [lauf] = await waehrendAndererAenderung(t, db, {
      laeufe: [[NEU, "telnyx", "--rueckbau", ALT]],
      aenderung: [RUFNUMMER_FREIGEBEN_SQL, [ALT]],
    });
    assert.deepEqual(tauschSpuren(await zustand(db)), spuren);
    assert.equal(lauf.status, 1, lauf.stdout);
    assert.match(lauf.stderr, /alte_nummer_nicht_aktiv/);
  });
}

function ersatzEintragen() {
  test("ersatz: der Agent nutzt die Nummer mit Ersatz-Spur trotz Platz hinten im Array", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitAlterNummer(t);
    if (!db) return;
    const state = await zustand(db);
    const alt = state.numbers[0];
    await nummerEintragen(db, { id: "num_neu", e164: NEU, tenantId: "owner" });
    await auftragEintragen(db, { id: "job_spur", tenantId: "owner", kind: "number_swap", numberId: "num_neu", idempotencyKey: `tausch_${alt.id}` });
    assert.equal(await gewaehlteNummer(db), NEU);
  });

  test("ersatz: --ersetzt traegt die neue Nummer ein, legt die Spur an und der Agent nutzt sie", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitAlterNummer(t);
    if (!db) return;
    const lauf = await skript(db, NEU, "telnyx", "--ersetzt", ALT);
    assert.equal(lauf.status, 0, lauf.stderr);
    const state = await zustand(db);
    const alt = state.numbers.find((nummer) => nummer.e164 === ALT);
    const neu = state.numbers.find((nummer) => nummer.e164 === NEU);
    assert.equal(neu.status, "active");
    assert.equal(neu.tenantId, "owner");
    assert.equal(alt.status, "active");
    const spuren = tauschSpuren(state);
    assert.equal(spuren.length, 1);
    assert.equal(spuren[0].numberId, neu.id);
    assert.equal(spuren[0].idempotencyKey, `tausch_${alt.id}`);
    assert.equal(spuren[0].tenantId, "owner");
    assert.equal(spuren[0].status, "done");
    assert.equal(await gewaehlteNummer(db), NEU);
  });

  test("ersatz: zweiter Lauf mit gleichen Argumenten aendert nichts", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitAlterNummer(t);
    if (!db) return;
    assert.equal((await skript(db, NEU, "telnyx", "--ersetzt", ALT)).status, 0);
    const davor = await zustand(db);
    const lauf = await skript(db, NEU, "telnyx", "--ersetzt", ALT);
    assert.equal(lauf.status, 0, lauf.stderr);
    assert.equal(tauschSpuren(await zustand(db)).length, 1);
    assert.equal((await zustand(db)).numbers.length, 2);
    assert.deepEqual((await zustand(db)).provisioningJobs, davor.provisioningJobs);
  });

  test("ersatz: alte Nummer nicht aktiv beim Mandanten owner bricht mit Exit 1 ab und schreibt nichts", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitAlterNummer(t);
    if (!db) return;
    const davor = await zustand(db);
    const lauf = await skript(db, NEU, "telnyx", "--ersetzt", FREMD);
    assert.equal(lauf.status, 1);
    assert.match(lauf.stderr, /\+12025550177/);
    assert.deepEqual((await zustand(db)).numbers, davor.numbers);
    assert.equal(tauschSpuren(await zustand(db)).length, 0);
  });

  test("ersatz: Nummer eines anderen Mandanten gilt nicht als alte Nummer des Mandanten owner", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await leereDatenbank(t);
    if (!db) return;
    await fremderMandant(db);
    await nummerEintragen(db, { id: "num_f", e164: FREMD, tenantId: FREMD_MANDANT });
    const lauf = await skript(db, NEU, "telnyx", "--ersetzt", FREMD);
    assert.equal(lauf.status, 1);
    assert.equal((await zustand(db)).numbers.some((nummer) => nummer.e164 === NEU), false);
  });

  test("ersatz: ohne --ersetzt traegt das Skript nur die Nummer ein, ohne Spur", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitAlterNummer(t);
    if (!db) return;
    const lauf = await skript(db, NEU, "telnyx");
    assert.equal(lauf.status, 0, lauf.stderr);
    const state = await zustand(db);
    assert.equal(state.numbers.length, 2);
    assert.equal(tauschSpuren(state).length, 0);
    assert.equal(await gewaehlteNummer(db), ALT);
  });

}

function ersatzAbbrueche() {
  test("ersatz: --ersetzt ohne Wert ist ein Aufruffehler mit Exit 1", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitAlterNummer(t);
    if (!db) return;
    const lauf = await skript(db, NEU, "telnyx", "--ersetzt");
    assert.equal(lauf.status, 1);
    assert.match(lauf.stderr, /Aufruf/);
    assert.equal((await zustand(db)).numbers.length, 1);
  });

  test("ersatz: neue Nummer gehoert schon einem anderen Mandanten, Abbruch mit Grund und ohne Spur", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitAlterNummer(t);
    if (!db) return;
    await fremderMandant(db);
    await nummerEintragen(db, { id: "num_f", e164: NEU, tenantId: FREMD_MANDANT });
    const davor = await datenbankInhalt(db);
    const lauf = await skript(db, NEU, "telnyx", "--ersetzt", ALT);
    assert.equal(lauf.status, 1);
    assert.match(lauf.stderr, /neue_nummer_nicht_aktiv/);
    assert.deepEqual(await datenbankInhalt(db), davor);
  });

  test("ersatz: neue Nummer ist beim Mandanten owner schon freigegeben, Abbruch mit Grund und ohne Schreiben", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitAlterNummer(t);
    if (!db) return;
    await nummerEintragen(db, { id: "num_frei", e164: NEU, tenantId: "owner", status: "released" });
    const davor = await datenbankInhalt(db);
    const lauf = await skript(db, NEU, "telnyx", "--ersetzt", ALT);
    assert.equal(lauf.status, 1);
    assert.match(lauf.stderr, /neue_nummer_nicht_aktiv/);
    assert.deepEqual(await datenbankInhalt(db), davor);
  });

  test("ersatz: alte Nummer ist schon durch eine andere Nummer ersetzt, Abbruch mit Grund", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitAlterNummer(t);
    if (!db) return;
    assert.equal((await skript(db, NEU, "telnyx", "--ersetzt", ALT)).status, 0);
    const davor = await datenbankInhalt(db);
    const lauf = await skript(db, FREMD, "telnyx", "--ersetzt", ALT);
    assert.equal(lauf.status, 1);
    assert.match(lauf.stderr, /andere_ersatz_spur/);
    assert.deepEqual(await datenbankInhalt(db), davor, "auch die neue Nummer ist nicht eingetragen");
  });

  test("ersatz: nicht aktive alte Nummer nennt den Grund im Abbruch", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await leereDatenbank(t);
    if (!db) return;
    const lauf = await skript(db, NEU, "telnyx", "--ersetzt", ALT);
    assert.equal(lauf.status, 1);
    assert.match(lauf.stderr, /alte_nummer_nicht_aktiv/);
  });

  test("ersatz: eine nicht aktive alte Nummer des Mandanten owner zaehlt nicht, Abbruch mit Grund", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitAlterNummer(t);
    if (!db) return;
    const state = await zustand(db);
    await sql(db, STATUS_SQL, [state.numbers[0].id, "released"]);
    const lauf = await skript(db, NEU, "telnyx", "--ersetzt", ALT);
    assert.equal(lauf.status, 1);
    assert.match(lauf.stderr, /alte_nummer_nicht_aktiv/);
    assert.equal(tauschSpuren(await zustand(db)).length, 0);
  });

  test("ersatz: ein Auftrag anderer Art mit gleichem Schluessel blockiert die Spur nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitAlterNummer(t);
    if (!db) return;
    const state = await zustand(db);
    await fremderMandant(db);
    await nummerEintragen(db, { id: "num_x", e164: null, tenantId: FREMD_MANDANT, status: "released" });
    await auftragEintragen(db, { id: "job_x", tenantId: FREMD_MANDANT, kind: "purchase", numberId: "num_x", idempotencyKey: `tausch_${state.numbers[0].id}` });
    const lauf = await skript(db, NEU, "telnyx", "--ersetzt", ALT);
    assert.equal(lauf.status, 0, lauf.stderr);
    assert.equal(tauschSpuren(await zustand(db)).length, 1);
  });

}

function ersatzSpuren() {
  test("ersatz: eine Spur zu einer anderen alten Nummer blockiert die Spur nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitAlterNummer(t);
    if (!db) return;
    const state = await zustand(db);
    await nummerEintragen(db, { id: "num_y", e164: null, tenantId: "owner", status: "released" });
    await auftragEintragen(db, { id: "job_y", tenantId: "owner", kind: "number_swap", numberId: "num_y", idempotencyKey: "tausch_num_anders" });
    const lauf = await skript(db, NEU, "telnyx", "--ersetzt", ALT);
    assert.equal(lauf.status, 0, lauf.stderr);
    const spuren = tauschSpuren(await zustand(db));
    assert.equal(spuren.length, 2);
    const unserSchluessel = `tausch_${state.numbers[0].id}`;
    assert.equal(spuren.filter((job) => job.idempotencyKey === unserSchluessel).length, 1);
  });

  test("ersatz: die neue Spur bekommt eine Kennung mit Vorsatz job_", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitAlterNummer(t);
    if (!db) return;
    assert.equal((await skript(db, NEU, "telnyx", "--ersetzt", ALT)).status, 0);
    assert.match(tauschSpuren(await zustand(db))[0].id, /^job_/);
  });

  test("ersatz: ein Abbruch schreibt die Datei nicht neu", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitAlterNummer(t);
    if (!db) return;
    const davor = await datenbankInhalt(db);
    const lauf = await skript(db, NEU, "telnyx", "--ersetzt", FREMD);
    assert.equal(lauf.status, 1);
    assert.deepEqual(await datenbankInhalt(db), davor);
  });

  test("rueckbau: entfernt die Spur, beide Nummern bleiben aktiv und der Agent nutzt wieder die alte", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitErsatz(t);
    if (!db) return;
    const lauf = await skript(db, NEU, "telnyx", "--rueckbau", ALT);
    assert.equal(lauf.status, 0, lauf.stderr);
    const state = await zustand(db);
    assert.equal(tauschSpuren(state).length, 0);
    assert.equal(state.numbers.length, 2);
    assert.deepEqual(state.numbers.map((nummer) => nummer.status), ["active", "active"]);
    assert.equal(await gewaehlteNummer(db), ALT);
    assert.equal(state.numbers.find((nummer) => nummer.e164 === NEU).tenantId, "owner");
  });

  test("rueckbau: zweiter Lauf meldet ok und aendert nichts", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitErsatz(t);
    if (!db) return;
    assert.equal((await skript(db, NEU, "telnyx", "--rueckbau", ALT)).status, 0);
    const davor = await datenbankInhalt(db);
    const lauf = await skript(db, NEU, "telnyx", "--rueckbau", ALT);
    assert.equal(lauf.status, 0, lauf.stderr);
    assert.match(lauf.stdout, /Rueckbau ok/);
    assert.deepEqual(await datenbankInhalt(db), davor);
  });

}

function rueckbau() {
  test("rueckbau: keine Spur und neue Nummer unbekannt bricht mit Grund ab", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitAlterNummer(t);
    if (!db) return;
    const lauf = await skript(db, NEU, "telnyx", "--rueckbau", ALT);
    assert.equal(lauf.status, 1);
    assert.match(lauf.stderr, /keine_spur/);
    assert.equal((await zustand(db)).numbers.length, 1);
  });

  test("rueckbau: Spur gehoert zu einer anderen Nummer, Abbruch ohne Schreiben", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitErsatz(t);
    if (!db) return;
    const davor = await zustand(db);
    assert.equal((await skript(db, FREMD, "telnyx")).status, 0);
    const mitFremd = await datenbankInhalt(db);
    const lauf = await skript(db, FREMD, "telnyx", "--rueckbau", ALT);
    assert.equal(lauf.status, 1);
    assert.match(lauf.stderr, /andere_ersatz_spur/);
    assert.deepEqual(await datenbankInhalt(db), mitFremd);
    assert.equal(tauschSpuren(davor).length, 1);
    assert.equal(tauschSpuren(await zustand(db)).length, 1);
  });

  test("rueckbau: alte Nummer nicht aktiv bricht mit Grund ab und laesst die Spur stehen", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitErsatz(t);
    if (!db) return;
    const state = await zustand(db);
    await sql(db, STATUS_SQL, [state.numbers.find((nummer) => nummer.e164 === ALT).id, "released"]);
    const lauf = await skript(db, NEU, "telnyx", "--rueckbau", ALT);
    assert.equal(lauf.status, 1);
    assert.match(lauf.stderr, /alte_nummer_nicht_aktiv/);
    assert.equal(tauschSpuren(await zustand(db)).length, 1);
  });

  test("rueckbau: andere Spuren und Auftraege bleiben stehen", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitErsatz(t);
    if (!db) return;
    const state = await zustand(db);
    await fremderMandant(db);
    await nummerEintragen(db, { id: "num_y", e164: null, tenantId: "owner", status: "released" });
    await nummerEintragen(db, { id: "num_x", e164: null, tenantId: FREMD_MANDANT, status: "released" });
    await auftragEintragen(db, { id: "job_y", tenantId: "owner", kind: "number_swap", numberId: "num_y", idempotencyKey: "tausch_num_anders" });
    await auftragEintragen(db, { id: "job_x", tenantId: FREMD_MANDANT, kind: "purchase", numberId: "num_x", idempotencyKey: `tausch_${state.numbers[0].id}` });
    assert.equal((await skript(db, NEU, "telnyx", "--rueckbau", ALT)).status, 0);
    assert.deepEqual((await zustand(db)).provisioningJobs.map((job) => job.id).sort(), ["job_x", "job_y"]);
    assert.deepEqual(tauschSpuren(await zustand(db)).map((job) => job.id), ["job_y"]);
  });

  test("rueckbau: --rueckbau ohne Wert ist ein Aufruffehler mit Exit 1", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitErsatz(t);
    if (!db) return;
    const lauf = await skript(db, NEU, "telnyx", "--rueckbau");
    assert.equal(lauf.status, 1);
    assert.match(lauf.stderr, /Aufruf/);
    assert.equal(tauschSpuren(await zustand(db)).length, 1);
  });

  test("rueckbau: zweiter Lauf schreibt die Datei nicht neu", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitErsatz(t);
    if (!db) return;
    assert.equal((await skript(db, NEU, "telnyx", "--rueckbau", ALT)).status, 0);
    const davor = await datenbankInhalt(db);
    assert.equal((await skript(db, NEU, "telnyx", "--rueckbau", ALT)).status, 0);
    assert.deepEqual(await datenbankInhalt(db), davor);
  });
}

describe("Ersatznummer-Skript auf Postgres", { concurrency: GLEICHZEITIGE_FAELLE }, () => {
  ersatzEintragen();
  ersatzAbbrueche();
  ersatzSpuren();
  rueckbau();
  gleichzeitig();
});
