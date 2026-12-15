import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { legeMandantAn, makePgTestStore, pflichtSchreibwegeVon } from "../pg-helpers.js";

const MANDANT = "tenant_ohne_wiederholung";
const MELDUNG = "Nutzungsereignis nicht gespeichert";
const IDS_SQL = "SELECT id FROM usage_event ORDER BY id";

const minute = (menge = 1) => ({
  tenantId: MANDANT,
  callId: null,
  kind: USAGE_EVENT_KIND.VOICE_MINUTE,
  quantity: menge,
  costCents: 3,
});

async function bereit() {
  const { store, runner, db } = await makePgTestStore();
  await legeMandantAn(store, MANDANT);
  await store.ensureTenant(MANDANT);
  await store.drainFlushes();
  const ids = async () => (await db.query(IDS_SQL)).rows.map((zeile) => zeile.id);
  return { store, runner, ids };
}

async function beiAusfall(runner, arbeit) {
  const meldungen = mock.method(console, "error", () => {});
  const datenbank = mock.method(runner, "withClient", () => Promise.reject(new Error("db weg")));
  try {
    return await arbeit(() => datenbank.mock.restore());
  } finally {
    datenbank.mock.restore();
    meldungen.mock.restore();
  }
}

async function nachAusfallAlleWegeLaufen(store) {
  const eigenes = store.recordUsageEvent(minute(2));
  await store.drainFlushes();
  store.markMeterEventsSent([eigenes.id]);
  await store.drainFlushes();
  await store.nutzungsereignisseNachladen(MANDANT);
  return eigenes;
}

test("Scheitert das Pflicht-Schreiben, bekommt der Aufrufer den Fehler und spaeteres Buchen schreibt das Ereignis nicht nach", async () => {
  const { store, runner, ids } = await bereit();
  const { recordUsageEventBestaetigt } = pflichtSchreibwegeVon(store);
  const verloren = await beiAusfall(runner, async (wiederherstellen) => {
    await assert.rejects(recordUsageEventBestaetigt(minute()), { message: MELDUNG });
    wiederherstellen();
    return store.load().usageEvents[0];
  });
  const eigenes = await nachAusfallAlleWegeLaufen(store);
  assert.deepEqual(await ids(), [eigenes.id]);
  assert.notEqual(verloren.id, eigenes.id);
});

test("Nachladen schreibt ein gescheitertes Pflicht-Ereignis nicht aus dem Speicher nach", async () => {
  const { store, runner, ids } = await bereit();
  const { recordUsageEventBestaetigt } = pflichtSchreibwegeVon(store);
  await beiAusfall(runner, async (wiederherstellen) => {
    await assert.rejects(recordUsageEventBestaetigt(minute()), { message: MELDUNG });
    wiederherstellen();
  });
  await store.nutzungsereignisseNachladen(MANDANT);
  assert.deepEqual(await ids(), []);
});

test("Ein gescheitertes Buchen ueber recordUsageEvent wird weder beim Markieren noch beim Nachladen nachgeschrieben", async () => {
  const { store, runner, ids } = await bereit();
  const verloren = await beiAusfall(runner, async (wiederherstellen) => {
    const ereignis = store.recordUsageEvent(minute());
    await store.drainFlushes();
    wiederherstellen();
    return ereignis;
  });
  const eigenes = store.recordUsageEvent(minute(2));
  await store.drainFlushes();
  store.markMeterEventsSent([eigenes.id]);
  await store.drainFlushes();
  await store.nutzungsereignisseNachladen(MANDANT);
  assert.deepEqual(await ids(), [eigenes.id]);
  assert.notEqual(verloren.id, eigenes.id);
});

test("Der Spiegel zaehlt ein gescheitertes Ereignis weiter fuer das Minutentor", async () => {
  const { store, runner } = await bereit();
  const grenze = { includedMinutes: 5, periodStartIso: "2000-01-01T00:00:00.000Z" };
  await beiAusfall(runner, async () => {
    store.recordUsageEvent(minute(5));
    await store.drainFlushes();
  });
  assert.equal(store.planMinutesExceeded(MANDANT, grenze), true);
});

test("Ein gelungenes Pflicht-Schreiben steht in der Tabelle", async () => {
  const { store, ids } = await bereit();
  await pflichtSchreibwegeVon(store).recordUsageEventBestaetigt(minute());
  const [ereignis] = store.load().usageEvents;
  assert.deepEqual(await ids(), [ereignis.id]);
});
