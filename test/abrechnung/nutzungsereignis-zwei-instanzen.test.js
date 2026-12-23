import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { bisDatenbankRuhig, legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";

const MANDANT = "tenant_nutzung_a";
const ANDERER = "tenant_nutzung_b";
const SCHREIBFEHLER_LOG = "[pg] nutzungsereignisse fehlgeschlagen:";
const ZEILEN_SQL = `SELECT id, tenant_id, call_id, number_id, kind, quantity::int AS quantity,
  cost_cents::int AS cost_cents, cost_micro_cents::int AS cost_micro_cents, occurred_at, stripe_meter_sent
  FROM usage_event ORDER BY id`;
const PERIODE_START = "2000-01-01T00:00:00.000Z";

async function zweiInstanzen() {
  const { store: a, runner, db } = await makePgTestStore();
  await legeMandantAn(a, MANDANT);
  await legeMandantAn(a, ANDERER);
  await a.ensureTenant(MANDANT);
  await a.ensureTenant(ANDERER);
  await a.drainFlushes();
  const b = makePgStore(runner);
  await b.init();
  const zeilen = async () => (await db.query(ZEILEN_SQL)).rows;
  return { a, b, runner, db, zeilen };
}

const minute = (tenantId, menge = 1) => ({
  tenantId,
  callId: null,
  kind: USAGE_EVENT_KIND.VOICE_MINUTE,
  quantity: menge,
  costCents: 3,
});

const idsDerTabelle = async (zeilen) => (await zeilen()).map((zeile) => zeile.id);

test("Ein Nutzungsereignis steht nach dem Buchen ohne save() mit allen Spalten in der Tabelle", async () => {
  const { a, runner, zeilen } = await zweiInstanzen();
  const ereignis = a.recordUsageEvent({
    tenantId: MANDANT,
    callId: "call_x",
    numberId: "num_x",
    kind: USAGE_EVENT_KIND.NUMBER_MONTH,
    quantity: 2,
    costCents: 500,
    costMicroCents: 42,
    occurredAt: "2026-11-01T10:00:00.000Z",
  });
  await bisDatenbankRuhig(runner);
  assert.deepEqual(await zeilen(), [
    {
      id: ereignis.id,
      tenant_id: MANDANT,
      call_id: "call_x",
      number_id: "num_x",
      kind: "number_month",
      quantity: 2,
      cost_cents: 500,
      cost_micro_cents: 42,
      occurred_at: "2026-11-01T10:00:00.000Z",
      stripe_meter_sent: false,
    },
  ]);
});

test("Ein Ereignis ohne Nummer und ohne Mikrocent bleibt in der Tabelle leer statt erfunden", async () => {
  const { a, runner, zeilen } = await zweiInstanzen();
  a.recordUsageEvent(minute(MANDANT));
  await bisDatenbankRuhig(runner);
  const [zeile] = await zeilen();
  assert.equal(zeile.number_id, null);
  assert.equal(zeile.cost_micro_cents, null);
  assert.equal(zeile.call_id, null);
});

test("Das Speichern einer Instanz mit veralteter Kopie loescht kein Ereignis der anderen Instanz", async () => {
  const { a, b, runner, zeilen } = await zweiInstanzen();
  const ereignis = a.recordUsageEvent(minute(MANDANT));
  await bisDatenbankRuhig(runner);
  b.save();
  await b.drainFlushes();
  assert.deepEqual(await idsDerTabelle(zeilen), [ereignis.id]);
});

test("Zwei Instanzen buchen nebeneinander, beide Ereignisse bleiben stehen", async () => {
  const { a, b, runner, zeilen } = await zweiInstanzen();
  const vonA = a.recordUsageEvent(minute(MANDANT));
  const vonB = b.recordUsageEvent(minute(MANDANT));
  await bisDatenbankRuhig(runner);
  a.save();
  await a.drainFlushes();
  assert.deepEqual(await idsDerTabelle(zeilen), [vonA.id, vonB.id].sort());
});

test("Instanz B liest das Ereignis, das Instanz A bucht, ohne Neustart", async () => {
  const { a, b, runner } = await zweiInstanzen();
  a.recordUsageEvent(minute(MANDANT, 5));
  a.recordUsageEvent(minute(ANDERER, 7));
  await bisDatenbankRuhig(runner);
  assert.equal(await b.gebuchteSprachminuten(MANDANT, PERIODE_START), 5);
  assert.equal(await b.gebuchteSprachminuten(ANDERER, PERIODE_START), 7, "die Minuten des anderen Mandanten zaehlen nur bei ihm");
});

const erstesArgument = (meldungen) => {
  const { mock } = meldungen;
  return mock.calls[0].arguments;
};

async function mitAusfallDerDatenbank(runner, arbeit) {
  const meldungen = mock.method(console, "error", () => {});
  const datenbank = mock.method(runner, "withClient", () => Promise.reject(new Error("db weg")));
  try {
    await arbeit(meldungen, () => datenbank.mock.restore());
  } finally {
    datenbank.mock.restore();
    meldungen.mock.restore();
  }
}

test("Faellt die Datenbank beim Buchen aus, steht der Fehler im Log und das Ereignis wird beim naechsten Buchen nicht nachgeschrieben", async () => {
  const { a, runner, zeilen } = await zweiInstanzen();
  let verloren;
  await mitAusfallDerDatenbank(runner, async (meldungen, wiederherstellen) => {
    verloren = a.recordUsageEvent(minute(MANDANT));
    await bisDatenbankRuhig(runner);
    await a.drainFlushes();
    assert.deepEqual(erstesArgument(meldungen), [SCHREIBFEHLER_LOG, "db weg"]);
    wiederherstellen();
  });
  assert.deepEqual(await zeilen(), []);
  const spaeter = a.recordUsageEvent(minute(MANDANT));
  await bisDatenbankRuhig(runner);
  assert.notEqual(verloren.id, spaeter.id);
  assert.deepEqual(await idsDerTabelle(zeilen), [spaeter.id]);
});

test("Das Schreiben setzt den Mandanten-Kontext je Mandant der vorgemerkten Ereignisse", async () => {
  const { a, runner } = await zweiInstanzen();
  const original = runner.withClient;
  const kontexte = [];
  const zugriffe = mock.method(runner, "withClient", (arbeit) =>
    original((client) =>
      arbeit({
        ...client,
        query: (text, parameter) => {
          if (text.includes("app.current_tenant")) kontexte.push(parameter[0]);
          return client.query(text, parameter);
        },
      }),
    ),
  );
  try {
    a.recordUsageEvent(minute(MANDANT));
    a.recordUsageEvent(minute(ANDERER));
    await bisDatenbankRuhig(runner);
  } finally {
    zugriffe.mock.restore();
  }
  assert.deepEqual([...new Set(kontexte)].sort(), [MANDANT, ANDERER]);
});

const PERIODENBEGINN = "2026-11-01T00:00:00.000Z";
const KURZ_VOR_PERIODENBEGINN = "2026-10-31T23:59:59.999Z";

test("Gebucht ab Periodenbeginn zaehlt das Ereignis am Periodenbeginn und keines davor", async () => {
  const { a, b, runner } = await zweiInstanzen();
  a.recordUsageEvent({ ...minute(MANDANT), occurredAt: KURZ_VOR_PERIODENBEGINN });
  a.recordUsageEvent({ ...minute(MANDANT, 5), occurredAt: PERIODENBEGINN });
  a.recordUsageEvent({ ...minute(ANDERER), occurredAt: PERIODENBEGINN });
  await bisDatenbankRuhig(runner);
  assert.equal(await b.gebuchteSprachminuten(MANDANT, PERIODENBEGINN), 5);
  assert.equal(await b.gebuchteSprachminuten(MANDANT, KURZ_VOR_PERIODENBEGINN), 6);
});
