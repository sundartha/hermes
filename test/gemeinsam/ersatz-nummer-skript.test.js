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
import { oeffneFassadeAufTestdatenbank, warteBis } from "../pg-helpers.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ALT = "+17067101188";
const NEU = "+12025550143";
const OWNER_SUB = "owner-sub-1";
const WEITERE = "+12025550177";
const ZEITGRENZE_MS = 120_000;
const GLEICHZEITIGE_FAELLE = 12;

const NUMMERN_SQL = "SELECT id, e164, tenant_id, provider, status FROM number ORDER BY created_at, id";
const AUFTRAEGE_SQL = "SELECT id, kind, number_id, idempotency_key, tenant_id, status FROM provisioning_job ORDER BY created_at, id";
const TABELLEN_SQL =
  "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name";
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
  return skriptMit(pgSpeicherUmgebung(db.adresse), argumente);
}

function skriptMit(umgebung, argumente) {
  return skriptLauf("seed-owner-number.js", [process.execPath, "scripts/seed-owner-number.js", ...argumente], {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, ...umgebung }),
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

function tauschSpuren(state) {
  return state.provisioningJobs.filter((job) => job.kind === "number_swap");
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
    const neue = [NEU, WEITERE];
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

function amSkript() {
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
    assert.equal(await gewaehlteNummer(db), NEU);
  });

  test("ersatz: ist die alte Nummer nicht eingetragen, endet das Skript mit Exit 1, nennt sie und den Grund und schreibt nichts", { timeout: ZEITGRENZE_MS }, async (t) => {
    const db = await mitAlterNummer(t);
    if (!db) return;
    const davor = await datenbankInhalt(db);
    const lauf = await skript(db, NEU, "telnyx", "--ersetzt", WEITERE);
    assert.equal(lauf.status, 1);
    assert.match(lauf.stderr, /alte_nummer_nicht_aktiv.*\+12025550177/);
    assert.deepEqual(await datenbankInhalt(db), davor);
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
}

for (const option of ["--ersetzt", "--rueckbau"]) {
  test(`${option} ohne Wert ist ein Aufruffehler mit Exit 1, noch bevor das Skript eine Datenbank braucht`, async () => {
    const lauf = await skriptMit({}, [NEU, "telnyx", option]);
    assert.equal(lauf.status, 1);
    assert.match(lauf.stderr, /^Aufruf: /);
  });
}

describe("Ersatznummer-Skript auf Postgres", { concurrency: GLEICHZEITIGE_FAELLE }, () => {
  amSkript();
  gleichzeitig();
});

const BEIDE_AKTIV = { alt: "aktiv", neu: "aktiv" };

const OHNE_AENDERUNG = [
  { aufruf: "eintragen", lage: "die alte Nummer gehört einem anderen Mandanten", nummern: { alt: "fremd" }, ergebnis: { ok: false, fehler: "alte_nummer_nicht_aktiv" } },
  { aufruf: "eintragen", lage: "die alte Nummer ist freigegeben", nummern: { alt: "freigegeben" }, ergebnis: { ok: false, fehler: "alte_nummer_nicht_aktiv" } },
  { aufruf: "eintragen", lage: "die neue Nummer gehört einem anderen Mandanten", nummern: { alt: "aktiv", neu: "fremd" }, ergebnis: { ok: false, fehler: "neue_nummer_nicht_aktiv" } },
  { aufruf: "eintragen", lage: "die neue Nummer ist freigegeben", nummern: { alt: "aktiv", neu: "freigegeben" }, ergebnis: { ok: false, fehler: "neue_nummer_nicht_aktiv" } },
  { aufruf: "eintragen", lage: "die alte Nummer ist schon durch eine andere ersetzt", nummern: { alt: "aktiv", andere: "aktiv" }, spuren: ["alt→andere"], ergebnis: { ok: false, fehler: "andere_ersatz_spur" } },
  { aufruf: "eintragen", lage: "der Ersatz ist schon eingetragen", nummern: BEIDE_AKTIV, spuren: ["alt→neu"], ergebnis: { ok: true, wert: null } },
  { aufruf: "entfernen", lage: "es gibt keine Spur, und die neue Nummer ist unbekannt", nummern: { alt: "aktiv" }, ergebnis: { ok: false, fehler: "keine_spur" } },
  { aufruf: "entfernen", lage: "die Spur zeigt auf eine andere Nummer", nummern: { ...BEIDE_AKTIV, andere: "aktiv" }, spuren: ["alt→andere"], ergebnis: { ok: false, fehler: "andere_ersatz_spur" } },
  { aufruf: "entfernen", lage: "die alte Nummer ist nicht mehr aktiv", nummern: { alt: "freigegeben", neu: "aktiv" }, spuren: ["alt→neu"], ergebnis: { ok: false, fehler: "alte_nummer_nicht_aktiv" } },
  { aufruf: "entfernen", lage: "der Ersatz ist schon zurückgebaut", nummern: BEIDE_AKTIV, ergebnis: { ok: true, wert: null } },
];

const MIT_AENDERUNG = [
  { aufruf: "eintragen", lage: "ein Kaufauftrag eines anderen Mandanten hat denselben Schlüssel", nummern: { alt: "aktiv" }, kaufauftraege: ["alt→fremde"], danach: ["number_swap alt→neu", "purchase alt→fremde"] },
  { aufruf: "eintragen", lage: "eine andere alte Nummer hat schon eine Spur", nummern: { alt: "aktiv", andere: "aktiv", dritte: "aktiv" }, spuren: ["dritte→andere"], danach: ["number_swap alt→neu", "number_swap dritte→andere"] },
  {
    aufruf: "entfernen",
    lage: "es gibt Aufträge zu anderen Nummern",
    nummern: { ...BEIDE_AKTIV, andere: "aktiv", dritte: "aktiv" },
    spuren: ["alt→neu", "dritte→andere"],
    kaufauftraege: ["alt→fremde"],
    danach: ["number_swap dritte→andere", "purchase alt→fremde"],
  },
];

const ROLLEN = ["alt", "neu", "andere", "dritte", "fremde"];
const LAGE_DER_NUMMER = { aktiv: ["eigen", "active"], freigegeben: ["eigen", "released"], fremd: ["fremd", "active"] };

const { speicher, db } = await oeffneFassadeAufTestdatenbank();

describe("Ersatz-Spur: Entscheidung an der Datenbank", () => {
  let faelle = 0;

  async function legeAn({ nummern, spuren = [], kaufauftraege = [] }) {
    faelle += 1;
    const praefix = `ersatz${faelle}`;
    const mandant = { eigen: `${praefix}-eigen`, fremd: `${praefix}-fremd` };
    const e164 = Object.fromEntries(ROLLEN.map((rolle, stelle) => [rolle, `+1202555${1000 + faelle * ROLLEN.length + stelle}`]));
    for (const id of Object.values(mandant)) await db.query("INSERT INTO tenant (id, status, idp_subject, country) VALUES ($1, 'active', $1, 'US')", [id]);
    for (const [rolle, lage] of Object.entries({ ...nummern, fremde: "fremd" })) {
      const [wem, status] = LAGE_DER_NUMMER[lage];
      await db.query("INSERT INTO number (id, tenant_id, e164, provider, status) VALUES ($1, $2, $3, 'telnyx', $4)", [`${praefix}-${rolle}`, mandant[wem], e164[rolle], status]);
    }
    const lege = (kind, wem) => async (spur) => {
      const [alt, neu] = spur.split("→");
      await db.query(
        `INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key, attempts, created_at) VALUES ($1, $2, $3, $4, 'done', $5, 1, now())`,
        [`${praefix}-${kind}-${alt}`, mandant[wem], `${praefix}-${neu}`, kind, `tausch_${praefix}-${alt}`],
      );
    };
    for (const spur of spuren) await lege("number_swap", "eigen")(spur);
    for (const auftrag of kaufauftraege) await lege("purchase", "fremd")(auftrag);
    return { praefix, e164, mandant };
  }

  const rufeAuf = (aufruf, { e164, mandant }) => {
    const aufgabe = { eintragen: "ersatzSpurEintragen", entfernen: "ersatzSpurEntfernen" }[aufruf];
    return speicher.nummernSql()[aufgabe]({ e164: e164.neu, alteE164: e164.alt, tenantId: mandant.eigen, provider: "telnyx" });
  };

  async function inhalt({ mandant }) {
    const zeilen = async (tabelle) => (await db.query(`SELECT t::text AS zeile FROM ${tabelle} t WHERE tenant_id = ANY($1) ORDER BY id`, [Object.values(mandant)])).rows.map(({ zeile }) => zeile);
    return { nummern: await zeilen("number"), auftraege: await zeilen("provisioning_job") };
  }

  async function auftraege({ praefix, e164, mandant }) {
    const { rows } = await db.query("SELECT j.kind, j.idempotency_key, n.e164 FROM provisioning_job j JOIN number n ON n.id = j.number_id WHERE j.tenant_id = ANY($1)", [Object.values(mandant)]);
    const rolle = (gesucht) => ROLLEN.find((eine) => e164[eine] === gesucht);
    return rows.map((zeile) => `${zeile.kind} ${zeile.idempotency_key.replace(`tausch_${praefix}-`, "")}→${rolle(zeile.e164)}`).sort();
  }

  for (const { aufruf, lage, ergebnis, ...angelegt } of OHNE_AENDERUNG) {
    test(`Ersatz ${aufruf}, ${lage}: das Ergebnis ist ${ergebnis.fehler ?? "ok"}, und Nummern und Aufträge bleiben, wie sie sind`, async () => {
      const fall = await legeAn(angelegt);
      const davor = await inhalt(fall);
      assert.deepEqual(await rufeAuf(aufruf, fall), ergebnis);
      assert.deepEqual(await inhalt(fall), davor);
    });
  }

  for (const { aufruf, lage, danach, ...angelegt } of MIT_AENDERUNG) {
    test(`Ersatz ${aufruf}, ${lage}: die eigene Spur wird geändert, jeder andere Auftrag bleibt`, async () => {
      const fall = await legeAn(angelegt);
      assert.deepEqual(await rufeAuf(aufruf, fall), { ok: true, wert: null });
      assert.deepEqual(await auftraege(fall), danach);
    });
  }
});
