import assert from "node:assert/strict";
import { before, test } from "node:test";

import pgTreiber from "pg";

import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";
import { PRICES } from "../_prices.js";

const SCHREIBFEHLER_LOG = "[pg] tenant-budget fehlgeschlagen:";
const MANDANT = "tenant_nachschreiben";
const ANDERER = "tenant_nachschreiben_anderer";
const ZEILEN_SQL =
  "SELECT tenant_id, budget_cents::int AS budget, hard_cap_cents::int AS decke FROM tenant_budget ORDER BY tenant_id";
const ABSTAND_MS = 30_000;
const BUSINESS = 900;
const STARTER = 300;
const CFG = { ...PRICES, defaultTenantBudgetCents: 1000, budgetMonthEnabled: false };

let pg;
let speicher;
let poolAufPglite;

before(async () => {
  [pg, speicher, { poolAufPglite }] = await importNachUmgebung(
    { VOICE_TARIFF_DEFAULT_CENTS: "6", ...pgSpeicherUmgebung("postgres://attrappe.invalid/hermes") },
    () => import("../pg-helpers.js"),
    () => import("../../src/store.js"),
    () => import("./server-mit-testdatenbank.js"),
  );
});

function simulierteUhr() {
  let jetzt = 0;
  let geplant = [];
  const stellen = (arbeit, ms) => {
    const termin = { arbeit, faellig: jetzt + ms };
    geplant.push(termin);
    return termin;
  };
  const vor = (ms) => {
    jetzt += ms;
    const faellige = geplant.filter((termin) => termin.faellig <= jetzt);
    geplant = geplant.filter((termin) => termin.faellig > jetzt);
    for (const { arbeit } of faellige) arbeit();
  };
  return { stellen, vor };
}

const neueStoerung = () => ({ schreiben: false, verbindung: false, versuche: [] });

const abfrageMit = (stoerung, client) => async (text, werte) => {
  if (text.includes("INSERT INTO tenant_budget")) {
    stoerung.versuche.push(werte[0]);
    if (stoerung.schreiben) throw new Error("Datenbank weg");
  }
  return client.query(text, werte);
};

function stoerbar(runner) {
  const stoerung = neueStoerung();
  const gestoert = {
    withClient: async (arbeit) => {
      if (stoerung.verbindung) throw new Error("Verbindung weg");
      return runner.withClient((client) => arbeit({ query: abfrageMit(stoerung, client), exec: client.exec }));
    },
  };
  return { stoerung, gestoert };
}

async function zweiInstanzen(t, { mitUhr = true } = {}) {
  const { store: b, runner, db } = await pg.makePgTestStore();
  for (const tenantId of [MANDANT, ANDERER]) {
    await pg.legeMandantAn(b, tenantId);
    await b.ensureTenant(tenantId);
  }
  const { stoerung, gestoert } = stoerbar(runner);
  const uhr = simulierteUhr();
  const a = pg.makePgStoreMitSperre(gestoert, mitUhr ? { setTimer: uhr.stellen } : {});
  await a.init();
  const log = t.mock.method(console, "error", () => {});
  const meldungen = () => {
    const alle = log.mock.calls.map(({ arguments: teile }) => teile);
    return alle.filter(([kopf]) => kopf === SCHREIBFEHLER_LOG);
  };
  const zeilen = async () => (await db.query(ZEILEN_SQL)).rows;
  return { a, b, runner, uhr, stoerung, meldungen, zeilen };
}

const decke = (store, tenantId = MANDANT) => store.tenantBudgetSnapshot(tenantId, CFG).capCents;
const betraege = (cents) => ({ budgetCents: cents, hardCapCents: cents });
const zeile = (cents, tenantId = MANDANT) => ({ tenant_id: tenantId, budget: cents, decke: cents });
const auffrischen = (store, tenantId = MANDANT) => pg.nutzungAuffrischenVon(store.load(), tenantId);

async function setzen(store, cents, tenantId = MANDANT) {
  store.setTenantBudget(tenantId, betraege(cents));
  await store.drainFlushes();
}

async function tarifWechseln(store, planSlug) {
  store.setTenantSubscription(MANDANT, { planSlug });
  await store.drainFlushes();
}

async function weiter(uhr, store, ms = ABSTAND_MS) {
  uhr.vor(ms);
  await store.drainFlushes();
}

async function gescheiterteSenkung(t) {
  const aufbau = await zweiInstanzen(t);
  await tarifWechseln(aufbau.a, "business");
  assert.deepEqual(await aufbau.zeilen(), [zeile(BUSINESS)]);
  aufbau.stoerung.schreiben = true;
  await tarifWechseln(aufbau.a, "starter");
  assert.deepEqual(await aufbau.zeilen(), [zeile(BUSINESS)]);
  return aufbau;
}

test("Nach einem einmal gescheiterten Schreiben rechnet die Instanz mit der niedrigeren Decke, Tabelle und Reserve behalten die alte", async (t) => {
  const { a, b, runner, stoerung, zeilen } = await gescheiterteSenkung(t);
  stoerung.schreiben = false;
  assert.equal(await auffrischen(a), true);
  assert.equal(decke(a), STARTER);
  assert.deepEqual(await zeilen(), [zeile(BUSINESS)]);
  const reserve = await speicher.makePostgresBudgetReserve(runner);
  const antwort = await reserve.reservieren({
    callId: "call_nachschreiben",
    tenantId: MANDANT,
    cents: 600,
    capCents: 100_000,
    ablaufS: 60,
    cfg: { budgetMonthEnabled: false },
  });
  assert.deepEqual(antwort, { reserviert: true });
  await setzen(b, BUSINESS);
  assert.equal(await auffrischen(a), true);
  assert.equal(decke(a), STARTER);
});

test("Solange das Schreiben scheitert, geht die Instanz ueber mehrere Auffrischungen nie auf die hoehere Decke zurueck", async (t) => {
  const { a, stoerung, meldungen, zeilen } = await gescheiterteSenkung(t);
  for (const durchlauf of [1, 2, 3]) {
    assert.equal(await auffrischen(a), true);
    assert.equal(decke(a), STARTER);
    assert.equal(meldungen().length, 1, `Auffrischung ${durchlauf}`);
  }
  assert.deepEqual(await zeilen(), [zeile(BUSINESS)]);
  stoerung.schreiben = false;
  assert.equal(await auffrischen(a), true);
  assert.deepEqual(await zeilen(), [zeile(BUSINESS)]);
  assert.equal(decke(a), STARTER);
});

test("Eine niedrigere Decke der Tabelle uebernimmt die Instanz auch bei offener Senkung", async (t) => {
  const { a, b } = await gescheiterteSenkung(t);
  await setzen(b, 100);
  assert.equal(await auffrischen(a), true);
  assert.equal(decke(a), 100);
});

test("Eine gleich hohe Decke der Tabelle uebernimmt die Instanz bei offener Senkung samt Budgetbetrag", async (t) => {
  const { a, b } = await gescheiterteSenkung(t);
  b.setTenantBudget(MANDANT, { budgetCents: 200, hardCapCents: STARTER });
  await b.drainFlushes();
  assert.equal(await auffrischen(a), true);
  assert.deepEqual(
    a.load().tenantBudgets.find((eintrag) => eintrag.tenantId === MANDANT),
    { tenantId: MANDANT, budgetCents: 200, hardCapCents: STARTER },
  );
});

test("Ohne neuen Ausloeser bleibt nach 30 Sekunden die alte Decke in der Tabelle und gilt fuer die zweite Instanz", async (t) => {
  const { a, b, uhr, stoerung, zeilen } = await gescheiterteSenkung(t);
  stoerung.schreiben = false;
  const versuche = stoerung.versuche.length;
  await weiter(uhr, a, ABSTAND_MS - 1);
  assert.deepEqual(await zeilen(), [zeile(BUSINESS)]);
  await weiter(uhr, a, 1);
  assert.deepEqual(await zeilen(), [zeile(BUSINESS)]);
  assert.equal(await auffrischen(b), true);
  assert.equal(decke(b), BUSINESS);
  await weiter(uhr, a);
  assert.equal(stoerung.versuche.length, versuche);
});

test("Nach einem Schreibfehler versucht die Instanz auch nach mehreren Abstaenden nichts erneut", async (t) => {
  const { a, uhr, stoerung, meldungen, zeilen } = await gescheiterteSenkung(t);
  for (const durchlauf of [1, 2]) {
    await weiter(uhr, a, ABSTAND_MS - 1);
    assert.equal(meldungen().length, 1, `vor Abstand ${durchlauf}`);
    await weiter(uhr, a, 1);
    assert.deepEqual(meldungen().at(-1), [SCHREIBFEHLER_LOG, "Datenbank weg"]);
    assert.equal(meldungen().length, 1, `nach Abstand ${durchlauf}`);
  }
  stoerung.schreiben = false;
  await weiter(uhr, a);
  assert.deepEqual(await zeilen(), [zeile(BUSINESS)]);
});

test("Ohne Datenbankverbindung folgt auf einen Schreibfehler kein weiterer Schreibversuch", async (t) => {
  const { a, uhr, stoerung, meldungen, zeilen } = await gescheiterteSenkung(t);
  stoerung.schreiben = false;
  stoerung.verbindung = true;
  await weiter(uhr, a);
  assert.deepEqual(meldungen(), [[SCHREIBFEHLER_LOG, "Datenbank weg"]]);
  assert.deepEqual(await zeilen(), [zeile(BUSINESS)]);
  stoerung.verbindung = false;
  await weiter(uhr, a);
  assert.deepEqual(await zeilen(), [zeile(BUSINESS)]);
});

function poolStoerbar(db) {
  const stoerung = neueStoerung();
  poolAufPglite(db);
  const Basis = pgTreiber.Pool;
  pgTreiber.Pool = class extends Basis {
    async connect() {
      const client = await super.connect();
      return { query: abfrageMit(stoerung, client), release: client.release };
    }
  };
  return stoerung;
}

async function dienstUndZweiteInstanz() {
  const db = await pg.pgliteAlsRolleOhneSuperuser();
  const b = pg.makePgStoreMitSperre({
    withClient: (arbeit) => arbeit({ query: db.query, exec: db.exec }),
  });
  await b.init();
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [MANDANT]);
  await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active')`, [MANDANT]);
  await b.init();
  const stoerung = poolStoerbar(db);
  const dienst = await oeffneSpeicherAn(speicher);
  return { dienst, b, stoerung };
}

const laufendeUhren = () => process.getActiveResourcesInfo().filter((art) => art === "Timeout").length;

test("Der Speicher des Dienstes schreibt nach 30 Sekunden nichts nach und ein Schreibfehler stellt keinen Zeitgeber", async (t) => {
  const { dienst, b, stoerung } = await dienstUndZweiteInstanz();
  t.mock.method(console, "error", () => {});
  await setzen(dienst, BUSINESS);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  stoerung.schreiben = true;
  await setzen(dienst, STARTER);
  stoerung.schreiben = false;
  assert.equal(await auffrischen(b), true);
  assert.equal(decke(b), BUSINESS);
  t.mock.timers.tick(ABSTAND_MS);
  await dienst.drainFlushes();
  assert.equal(await auffrischen(b), true);
  assert.equal(decke(b), BUSINESS);
  t.mock.timers.reset();
  t.after(() => {
    stoerung.schreiben = false;
  });
  stoerung.schreiben = true;
  const vorher = laufendeUhren();
  await setzen(dienst, 100);
  assert.ok(laufendeUhren() <= vorher);
});

test("Ohne Zeile in der Tabelle legt die Instanz nach einem Schreibfehler spaeter keine an", async (t) => {
  const { a, uhr, stoerung, zeilen } = await zweiInstanzen(t);
  stoerung.schreiben = true;
  await setzen(a, STARTER);
  assert.equal(await auffrischen(a), true);
  assert.equal(decke(a), STARTER);
  assert.deepEqual(await zeilen(), []);
  stoerung.schreiben = false;
  await weiter(uhr, a);
  assert.deepEqual(await zeilen(), []);
});

test("Die Wiederholung hebt die Decke einer anderen Instanz nie an", async (t) => {
  const { a, b, uhr, stoerung, zeilen } = await gescheiterteSenkung(t);
  await setzen(b, 100);
  stoerung.schreiben = false;
  await weiter(uhr, a);
  assert.deepEqual(await zeilen(), [zeile(100)]);
  assert.equal(await auffrischen(a), true);
  assert.equal(decke(a), 100);
});

test("Die Wiederholung ueberschreibt eine gleich hohe Decke einer anderen Instanz nicht", async (t) => {
  const { a, b, uhr, stoerung, zeilen } = await gescheiterteSenkung(t);
  b.setTenantBudget(MANDANT, { budgetCents: 200, hardCapCents: STARTER });
  await b.drainFlushes();
  stoerung.schreiben = false;
  await weiter(uhr, a);
  assert.deepEqual(await zeilen(), [{ tenant_id: MANDANT, budget: 200, decke: STARTER }]);
});

test("Eine gescheiterte Anhebung wird ueber eine niedrigere Zeile nicht nachgeholt", async (t) => {
  const { a, b, uhr, stoerung, zeilen } = await zweiInstanzen(t);
  await setzen(a, STARTER);
  stoerung.schreiben = true;
  await setzen(a, BUSINESS);
  stoerung.schreiben = false;
  await weiter(uhr, a);
  assert.deepEqual(await zeilen(), [zeile(STARTER)]);
  assert.equal(await auffrischen(a), true);
  assert.equal(decke(a), STARTER);
  await setzen(b, BUSINESS);
  assert.equal(await auffrischen(a), true);
  assert.equal(decke(a), BUSINESS);
});

test("Eine spaetere gelungene Decke wird von keiner alten Wiederholung ueberschrieben", async (t) => {
  const { a, uhr, stoerung, zeilen } = await gescheiterteSenkung(t);
  stoerung.schreiben = false;
  await setzen(a, 600);
  const versuche = stoerung.versuche.length;
  await weiter(uhr, a);
  assert.equal(await auffrischen(a), true);
  assert.deepEqual(await zeilen(), [zeile(600)]);
  assert.equal(decke(a), 600);
  assert.equal(stoerung.versuche.length, versuche);
});

test("Von zwei gescheiterten Decken sperrt die juengste, nachgeschrieben wird keine", async (t) => {
  const { a, uhr, stoerung, zeilen } = await gescheiterteSenkung(t);
  await setzen(a, 600);
  stoerung.schreiben = false;
  await weiter(uhr, a);
  assert.deepEqual(await zeilen(), [zeile(BUSINESS)]);
  assert.equal(await auffrischen(a), true);
  assert.equal(decke(a), 600);
});

test("Die Sperre betrifft nur den Mandanten, dessen Schreiben scheiterte, und schreibt nichts", async (t) => {
  const { a, b, uhr, stoerung, zeilen } = await gescheiterteSenkung(t);
  await setzen(b, 500, ANDERER);
  assert.equal(await auffrischen(a, ANDERER), true);
  assert.equal(decke(a, ANDERER), 500);
  stoerung.schreiben = false;
  stoerung.versuche.length = 0;
  await weiter(uhr, a);
  assert.deepEqual(stoerung.versuche, []);
  assert.deepEqual(await zeilen(), [zeile(BUSINESS), zeile(500, ANDERER)]);
});

test("Gescheiterte Decken zweier Mandanten werden beide nicht nachgeschrieben", async (t) => {
  const { a, uhr, stoerung, zeilen } = await gescheiterteSenkung(t);
  await setzen(a, 500, ANDERER);
  stoerung.schreiben = false;
  await weiter(uhr, a);
  assert.deepEqual(await zeilen(), [zeile(BUSINESS)]);
});

test("Ohne Zeitgeber gelingt das Auffrischen trotz Schreibfehler und schreibt die Decke nicht nach", async (t) => {
  const { a, stoerung, meldungen, zeilen } = await zweiInstanzen(t, { mitUhr: false });
  stoerung.schreiben = true;
  await setzen(a, STARTER);
  assert.deepEqual(meldungen(), [[SCHREIBFEHLER_LOG, "Datenbank weg"]]);
  assert.equal(await auffrischen(a), true);
  assert.equal(decke(a), STARTER);
  stoerung.schreiben = false;
  assert.equal(await auffrischen(a), true);
  assert.deepEqual(await zeilen(), []);
});

test("Ohne gescheitertes Schreiben schreibt eine Instanz nie eine Decke nach", async (t) => {
  const { a, b, uhr, stoerung, meldungen, zeilen } = await zweiInstanzen(t);
  await setzen(a, STARTER);
  await setzen(b, BUSINESS);
  assert.equal(await auffrischen(a), true);
  await weiter(uhr, a);
  assert.deepEqual(stoerung.versuche, [MANDANT]);
  assert.deepEqual(meldungen(), []);
  assert.deepEqual(await zeilen(), [zeile(BUSINESS)]);
  assert.equal(decke(a), BUSINESS);
});
