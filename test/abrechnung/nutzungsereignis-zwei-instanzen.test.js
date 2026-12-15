import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";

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
  const { a, zeilen } = await zweiInstanzen();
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
  await a.drainFlushes();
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
  const { a, zeilen } = await zweiInstanzen();
  a.recordUsageEvent(minute(MANDANT));
  await a.drainFlushes();
  const [zeile] = await zeilen();
  assert.equal(zeile.number_id, null);
  assert.equal(zeile.cost_micro_cents, null);
  assert.equal(zeile.call_id, null);
});

test("Das Speichern einer Instanz mit veralteter Kopie loescht kein Ereignis der anderen Instanz", async () => {
  const { a, b, zeilen } = await zweiInstanzen();
  const ereignis = a.recordUsageEvent(minute(MANDANT));
  await a.drainFlushes();
  b.save();
  await b.drainFlushes();
  assert.deepEqual(await idsDerTabelle(zeilen), [ereignis.id]);
});

test("Zwei Instanzen buchen nebeneinander, beide Ereignisse bleiben stehen", async () => {
  const { a, b, zeilen } = await zweiInstanzen();
  const vonA = a.recordUsageEvent(minute(MANDANT));
  const vonB = b.recordUsageEvent(minute(MANDANT));
  await Promise.all([a.drainFlushes(), b.drainFlushes()]);
  a.save();
  await a.drainFlushes();
  assert.deepEqual(await idsDerTabelle(zeilen), [vonA.id, vonB.id].sort());
});

test("Instanz B liest das Ereignis, das Instanz A bucht, ohne Neustart", async () => {
  const { a, b } = await zweiInstanzen();
  const grenze = { includedMinutes: 5, periodStartIso: PERIODE_START };
  a.recordUsageEvent(minute(MANDANT, 5));
  await a.drainFlushes();
  assert.equal(b.planMinutesExceeded(MANDANT, grenze), false);
  await b.nutzungsereignisseNachladen(MANDANT);
  assert.equal(b.planMinutesExceeded(MANDANT, grenze), true);
  assert.equal(b.load().usageEvents.length, 1);
  await b.nutzungsereignisseNachladen(MANDANT);
  assert.equal(b.load().usageEvents.length, 1);
});

test("Nachladen eines Mandanten holt kein Ereignis eines anderen Mandanten", async () => {
  const { a, b } = await zweiInstanzen();
  a.recordUsageEvent(minute(MANDANT));
  a.recordUsageEvent(minute(ANDERER));
  await a.drainFlushes();
  await b.nutzungsereignisseNachladen(MANDANT);
  assert.deepEqual(mandantenDerKopie(b), [MANDANT]);
});

test("Nachladen ohne Mandant holt die Ereignisse aller Mandanten", async () => {
  const { a, b } = await zweiInstanzen();
  a.recordUsageEvent(minute(MANDANT));
  a.recordUsageEvent(minute(ANDERER));
  await a.drainFlushes();
  await b.nutzungsereignisseNachladen();
  assert.deepEqual(mandantenDerKopie(b), [MANDANT, ANDERER].sort());
});

const mandantenDerKopie = (store) => {
  const { usageEvents } = store.load();
  return usageEvents.map((ereignis) => ereignis.tenantId).sort();
};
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
    await a.drainFlushes();
    assert.deepEqual(erstesArgument(meldungen), [SCHREIBFEHLER_LOG, "db weg"]);
    assert.equal(a.load().usageEvents.length, 1);
    wiederherstellen();
  });
  assert.deepEqual(await zeilen(), []);
  const spaeter = a.recordUsageEvent(minute(MANDANT));
  await a.drainFlushes();
  assert.notEqual(verloren.id, spaeter.id);
  assert.deepEqual(await idsDerTabelle(zeilen), [spaeter.id]);
});

test("Ein nicht geschriebenes Ereignis wird beim Nachladen nicht nachgeschrieben", async () => {
  const { a, runner, zeilen } = await zweiInstanzen();
  let verloren;
  await mitAusfallDerDatenbank(runner, async (_meldungen, wiederherstellen) => {
    verloren = a.recordUsageEvent(minute(MANDANT));
    await a.drainFlushes();
    wiederherstellen();
  });
  await a.nutzungsereignisseNachladen(MANDANT);
  assert.notEqual(verloren, undefined);
  assert.deepEqual(await idsDerTabelle(zeilen), []);
});

test("Faellt die Datenbank beim Nachladen aus, bleibt die Kopie unveraendert und der Fehler steht im Log", async () => {
  const { a, b, runner } = await zweiInstanzen();
  a.recordUsageEvent(minute(MANDANT));
  await a.drainFlushes();
  await mitAusfallDerDatenbank(runner, async (meldungen) => {
    await b.nutzungsereignisseNachladen(MANDANT);
    assert.deepEqual(erstesArgument(meldungen), [SCHREIBFEHLER_LOG, "db weg"]);
  });
  assert.deepEqual(b.load().usageEvents, []);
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
    await a.drainFlushes();
  } finally {
    zugriffe.mock.restore();
  }
  assert.deepEqual([...new Set(kontexte)].sort(), [MANDANT, ANDERER]);
});

const PERIODENBEGINN = "2026-11-01T00:00:00.000Z";
const KURZ_VOR_PERIODENBEGINN = "2026-10-31T23:59:59.999Z";

const idsDerKopie = (store) => {
  const { usageEvents } = store.load();
  return usageEvents.map((ereignis) => ereignis.id).sort();
};

test("Nachladen ab Periodenbeginn holt das Ereignis am Periodenbeginn und keines davor, ohne Grenze alles", async () => {
  const { a, b } = await zweiInstanzen();
  const davor = a.recordUsageEvent({ ...minute(MANDANT), occurredAt: KURZ_VOR_PERIODENBEGINN });
  const amBeginn = a.recordUsageEvent({ ...minute(MANDANT, 5), occurredAt: PERIODENBEGINN });
  a.recordUsageEvent({ ...minute(ANDERER), occurredAt: PERIODENBEGINN });
  await a.drainFlushes();
  await b.nutzungsereignisseNachladen(MANDANT, { abIso: PERIODENBEGINN });
  assert.deepEqual(idsDerKopie(b), [amBeginn.id]);
  assert.equal(b.planMinutesExceeded(MANDANT, { includedMinutes: 5, periodStartIso: PERIODENBEGINN }), true);
  await b.nutzungsereignisseNachladen(MANDANT);
  assert.deepEqual(idsDerKopie(b), [davor.id, amBeginn.id].sort());
});

test("Nachladen ohne Periodenbeginn holt keine Zeile und schreibt das eigene gescheiterte Ereignis nicht nach", async () => {
  const { a, b, runner, zeilen } = await zweiInstanzen();
  const vonA = a.recordUsageEvent(minute(MANDANT));
  await a.drainFlushes();
  let offen;
  await mitAusfallDerDatenbank(runner, async (_meldungen, wiederherstellen) => {
    offen = b.recordUsageEvent(minute(MANDANT));
    await b.drainFlushes();
    wiederherstellen();
  });
  await b.nutzungsereignisseNachladen(MANDANT, { abIso: null });
  assert.deepEqual(idsDerKopie(b), [offen.id]);
  assert.deepEqual(await idsDerTabelle(zeilen), [vonA.id]);
});
