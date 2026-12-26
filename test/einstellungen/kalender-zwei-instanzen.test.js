import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { makeReadRoutes } from "../../src/anrufe/routen/api-read.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makePgTestStore, makePgStore, legeMandantAn } from "../pg-helpers.js";
import { kundeAttrappe } from "../helpers.js";
import { ohneZuWarten } from "../gemeinsam/speicher-mit-haltestellen.js";
import { mitAboGelesen } from "../helpers/abo-gelesen-attrappe.js";

const EIGENTUEMER = "owner";
const ANDERER = "mandant-kalender";
const MORGEN = "2030-03-01T10:00:00.000Z";
const MORGEN_ENDE = "2030-03-01T11:00:00.000Z";
const SPAETER = "2030-03-02T10:00:00.000Z";
const SPAETER_ENDE = "2030-03-02T11:00:00.000Z";
const ZEITGRENZE = { timeout: 120_000 };
const ZEILEN_SQL =
  "SELECT id, tenant_id, title, starts_at, ends_at FROM calendar_event WHERE title LIKE 'T-%' ORDER BY title";

async function zweiInstanzen() {
  const { store: a, runner, db } = await makePgTestStore();
  const b = makePgStore(runner);
  await b.init();
  const zeilen = async () => (await db.query(ZEILEN_SQL)).rows;
  return { a, b, zeilen, db };
}

const termin = (tenantId, title, [startIso, endIso]) => ({ tenantId, title, startIso, endIso });
const FRUEH = [MORGEN, MORGEN_ENDE];
const SPAET = [SPAETER, SPAETER_ENDE];

test("Instanz B liest den Termin von Instanz A ohne Neustart", async () => {
  const { a, b } = await zweiInstanzen();
  const angelegt = await a.addCalendarEvent(termin(EIGENTUEMER, "T-A", FRUEH));
  const gelesen = (await b.getCalendar(EIGENTUEMER)).filter((ev) => ev.title === "T-A");
  assert.deepEqual(gelesen, [{ id: angelegt.id, title: "T-A", start: MORGEN, end: MORGEN_ENDE }]);
});

test("Instanz A ueberschreibt den Termin von Instanz B nicht", async () => {
  const { a, b, zeilen } = await zweiInstanzen();
  await a.addCalendarEvent(termin(EIGENTUEMER, "T-A", FRUEH));
  await b.addCalendarEvent(termin(EIGENTUEMER, "T-B", SPAET));
  assert.deepEqual(
    (await zeilen()).map((zeile) => [zeile.title, zeile.starts_at, zeile.ends_at]),
    [
      ["T-A", MORGEN, MORGEN_ENDE],
      ["T-B", SPAETER, SPAETER_ENDE],
    ],
  );
});

test("Haengt das Anlegen eines Anrufs in der Datenbank, liest der Kunde seinen Kalender trotzdem sofort", ZEITGRENZE, async () => {
  const { db } = await makePgTestStore();
  const anlegen = { angekommen: Promise.withResolvers(), weiter: Promise.withResolvers() };
  const abfrage = async (text, werte) => {
    if (/INSERT\s+INTO\s+call\b/i.test(text)) {
      anlegen.angekommen.resolve();
      await anlegen.weiter.promise;
    }
    return db.query(text, werte);
  };
  const store = makePgStore({ withClient: (arbeit) => arbeit({ query: abfrage, exec: (sql) => db.exec(sql) }) });
  await store.init();
  await store.addCalendarEvent(termin(EIGENTUEMER, "T-A", FRUEH));
  const call = store.createCall({ direction: "outbound", from: "+49", to: "+4915112345678", tenantId: EIGENTUEMER });
  const haengend = store.persistCall(call.id);
  try {
    await ohneZuWarten(anlegen.angekommen.promise, "Testaufbau: das Anlegen des Anrufs kam nicht bei der Datenbank an");
    const gelesen = await ohneZuWarten(store.getCalendar(EIGENTUEMER), "Der Kalender wartet auf das haengende Anlegen eines Anrufs");
    assert.ok(gelesen.some((ev) => ev.title === "T-A"));
  } finally {
    anlegen.weiter.resolve();
    await haengend;
  }
});

test("Der Kalender ist nach Beginn sortiert", async () => {
  const { a, b } = await zweiInstanzen();
  await a.addCalendarEvent(termin(EIGENTUEMER, "T-spaet", SPAET));
  await b.addCalendarEvent(termin(EIGENTUEMER, "T-frueh", FRUEH));
  const titel = (await a.getCalendar(EIGENTUEMER))
    .filter((ev) => ev.title.startsWith("T-"))
    .map((ev) => ev.title);
  assert.deepEqual(titel, ["T-frueh", "T-spaet"]);
});

test("Ein Terminkonflikt zeigt den Termin von Instanz A in Instanz B", async () => {
  const { a, b } = await zweiInstanzen();
  const angelegt = await a.addCalendarEvent(termin(EIGENTUEMER, "T-A", FRUEH));
  const konflikt = await b.findConflict(
    EIGENTUEMER,
    "2030-03-01T10:30:00.000Z",
    "2030-03-01T10:45:00.000Z",
  );
  assert.equal(konflikt.id, angelegt.id);
  assert.equal(await b.findConflict(EIGENTUEMER, MORGEN_ENDE, SPAETER), null);
});

test("Ein Mandant liest keinen Termin eines anderen Mandanten", async () => {
  const { a, b } = await zweiInstanzen();
  await legeMandantAn(a, ANDERER);
  await a.addCalendarEvent(termin(ANDERER, "T-fremd", FRUEH));
  assert.deepEqual(
    (await b.getCalendar(EIGENTUEMER)).filter((ev) => ev.title === "T-fremd"),
    [],
  );
  assert.deepEqual(
    (await b.getCalendar(ANDERER)).map((ev) => ev.title),
    ["T-fremd"],
  );
  assert.equal(await b.findConflict(EIGENTUEMER, MORGEN, MORGEN_ENDE), null);
});

test("Ein Fehler der Kalendertabelle wirft und wird gemeldet", async () => {
  const { runner } = await makePgTestStore();
  const meldungen = [];
  const original = console.error;
  console.error = (...teile) => meldungen.push(teile.join(" "));
  const defekt = {
    withClient: (arbeit) =>
      runner.withClient((client) =>
        arbeit({
          ...client,
          query: (text, parameter) =>
            text.includes("calendar_event")
              ? Promise.reject(new Error("Tabelle weg"))
              : client.query(text, parameter),
        }),
      ),
  };
  const store = makePgStore(defekt);
  try {
    await assert.rejects(() => store.getCalendar(EIGENTUEMER), /Tabelle weg/);
    await assert.rejects(
      () => store.addCalendarEvent(termin(EIGENTUEMER, "T-x", MORGEN, MORGEN_ENDE)),
      /Tabelle weg/,
    );
  } finally {
    console.error = original;
  }
  assert.equal(
    meldungen.filter((text) => text.includes("[pg] kalender fehlgeschlagen: Tabelle weg")).length,
    2,
  );
});

const JETZT = "2030-03-01T12:00:00.000Z";

async function kalenderAmZustand(t, termine) {
  const store = mitAboGelesen({
    load: () => ({ calls: [], actionItems: [], notifications: [], numbers: [], usageEvents: [] }),
    nummernbildVon: async () => ({ numbers: [], provisioningJobs: [] }),
    gebuchteSprachminuten: async () => 0,
    tenantContext: () => ({ settings: {}, ownerName: "Jonas" }),
    kundeOderRueckfall: async () => kundeAttrappe({ settings: {}, ownerName: "Jonas" }),
    exportTenantData: () => ({ calls: [], actionItems: [], notifications: [] }),
    exportTenantDataGelesen: () => ({ calls: [], actionItems: [], notifications: [] }),
    zaehleAnrufeSeit: () => 0,
    usageOf: () => ({ inputTokens: 0, outputTokens: 0, costCents: 0, calls: 0 }),
    tenantSubscription: () => ({
      planSlug: null,
      currentPeriodStart: null,
      currentPeriodEnd: null,
      periodCreditRevoked: false,
    }),
    getCalendar: async () => termine,
  });
  const app = express();
  app.use(
    makeReadRoutes({
      store,
      config: withConfigNamespaces({ claudeModel: "claude-haiku-4-5", voiceEngine: "budget" }),
      audit: () => {},
      tenant: {
        requestTenant: () => EIGENTUEMER,
        requireTenant: () => EIGENTUEMER,
        tenantOwnsCall: () => true,
      },
    }),
  );
  const server = await new Promise((fertig) => {
    const s = app.listen(0, "127.0.0.1", () => fertig(s));
  });
  try {
    t.mock.timers.enable({ apis: ["Date"], now: new Date(JETZT).getTime() });
    const antwort = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/state`);
    t.mock.timers.reset();
    return (await antwort.json()).calendar;
  } finally {
    t.mock.timers.reset();
    await new Promise((fertig) => server.close(fertig));
  }
}

test("Ein Termin, der genau jetzt endet, steht noch im anstehenden Kalender", async (t) => {
  const davor = { id: "davor", end: "2030-03-01T11:59:59.999Z" };
  const genau = { id: "genau", end: JETZT };
  const danach = { id: "danach", end: "2030-03-01T12:00:00.001Z" };
  assert.deepEqual(await kalenderAmZustand(t, [davor, genau, danach]), [genau, danach]);
});
