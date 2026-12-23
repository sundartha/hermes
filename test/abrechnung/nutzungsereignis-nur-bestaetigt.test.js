import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { makeMetering } from "../../src/billing/eingang.ts";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";

const MANDANT = "tenant_nur_bestaetigt";
const ANGENOMMEN = "2026-11-02T10:00:00.000Z";
const NACH_90_SEKUNDEN = "2026-11-02T10:01:30.000Z";

const ZEILEN_SQL = "SELECT id, call_id, kind, quantity::int AS quantity FROM usage_event ORDER BY id";

async function bereit() {
  const { store, db, runner } = await makePgTestStore();
  await legeMandantAn(store, MANDANT);
  await store.ensureTenant(MANDANT);
  await store.drainFlushes();
  const zeilen = async () => (await db.query(ZEILEN_SQL)).rows.map((zeile) => ({ ...zeile }));
  return { store, runner, zeilen, metering: makeMetering({ store }) };
}

const beendeterAnruf = (id) => ({ id, tenantId: MANDANT, answeredAt: ANGENOMMEN, endedAt: NACH_90_SEKUNDEN });

test("Sind die Sprachminuten eines Anrufs gebucht, steht ihre Zeile in usage_event, ohne dass jemand auf Hintergrundarbeit wartet", async () => {
  const { metering, zeilen } = await bereit();

  await metering.recordVoiceMinuteMeter(beendeterAnruf("call_sofort"));

  assert.deepEqual(await zeilen(), [{ id: "ue_voice_call_sofort", call_id: "call_sofort", kind: "voice_minute", quantity: 2 }]);
});

test("Scheitert das Schreiben der Sprachminuten, erfaehrt es der Aufrufer und es steht keine Zeile in usage_event", async () => {
  const { metering, runner, zeilen } = await bereit();
  const meldungen = mock.method(console, "error", () => {});
  const datenbank = mock.method(runner, "withClient", () => Promise.reject(new Error("db weg")));
  try {
    await assert.rejects(Promise.resolve(metering.recordVoiceMinuteMeter(beendeterAnruf("call_ausfall"))));
  } finally {
    datenbank.mock.restore();
    meldungen.mock.restore();
  }

  assert.deepEqual(await zeilen(), []);
});

test("Der Speicher bietet nur noch den bestaetigten Weg zum Buchen eines Nutzungsereignisses an", async () => {
  const { store } = await bereit();
  const fassade = await import("../../src/store.js");

  assert.equal(store.recordUsageEvent, undefined, "pg-Speicher: kein unbestaetigter Nebenweg");
  assert.equal(fassade.recordUsageEvent, undefined, "Fassade: kein unbestaetigter Nebenweg");
  assert.equal(typeof store.recordUsageEventBestaetigt, "function", "der bestaetigte Weg bleibt");
});
