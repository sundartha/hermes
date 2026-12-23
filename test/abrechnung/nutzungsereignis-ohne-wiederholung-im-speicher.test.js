import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { bisDatenbankRuhig, legeMandantAn, makePgTestStore } from "../pg-helpers.js";

const MANDANT = "tenant_ohne_wiederholung";
const MELDUNG = "Nutzungsereignis nicht gespeichert";
const IDS_SQL = "SELECT id FROM usage_event ORDER BY id";

const minute = (id, menge = 1) => ({
  id,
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

async function nachAusfallWeiterBuchen(store, runner) {
  const eigenes = store.recordUsageEvent(minute("ue_nach_ausfall", 2));
  await bisDatenbankRuhig(runner);
  await store.recordUsageEventBestaetigt(minute("ue_nach_ausfall_bestaetigt", 2));
  return eigenes;
}

test("Scheitert das Pflicht-Schreiben, bekommt der Aufrufer den Fehler und spaeteres Buchen schreibt das Ereignis nicht nach", async () => {
  const { store, runner, ids } = await bereit();
  await beiAusfall(runner, async (wiederherstellen) => {
    await assert.rejects(store.recordUsageEventBestaetigt(minute("ue_verloren")), { message: MELDUNG });
    wiederherstellen();
  });
  const eigenes = await nachAusfallWeiterBuchen(store, runner);
  assert.deepEqual(await ids(), [eigenes.id, "ue_nach_ausfall_bestaetigt"].sort());
});

test("Ein gescheitertes Buchen ueber recordUsageEvent wird beim naechsten Buchen nicht nachgeschrieben", async () => {
  const { store, runner, ids } = await bereit();
  const verloren = await beiAusfall(runner, async (wiederherstellen) => {
    const ereignis = store.recordUsageEvent(minute("ue_verloren_ohne_bestaetigung"));
    await bisDatenbankRuhig(runner);
    await store.drainFlushes();
    wiederherstellen();
    return ereignis;
  });
  const eigenes = await nachAusfallWeiterBuchen(store, runner);
  assert.deepEqual(await ids(), [eigenes.id, "ue_nach_ausfall_bestaetigt"].sort());
  assert.notEqual(verloren.id, eigenes.id);
});

test("Ein gelungenes Pflicht-Schreiben steht in der Tabelle", async () => {
  const { store, ids } = await bereit();
  await store.recordUsageEventBestaetigt(minute("ue_gelungen"));
  assert.deepEqual(await ids(), ["ue_gelungen"]);
});
