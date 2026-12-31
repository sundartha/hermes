import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { inAusleihe, sitzungsSperre } from "../gemeinsam/sitzungs-sperre.js";
import { legeMandantAn, makePgStore, makePgTestStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const MANDANT = "tenant_nutzung_a";
const ANDERER = "tenant_nutzung_b";
const ZEILEN_SQL = `SELECT id, tenant_id, call_id, number_id, kind, quantity::int AS quantity,
  cost_cents::int AS cost_cents, cost_micro_cents::int AS cost_micro_cents, occurred_at, stripe_meter_sent
  FROM usage_event ORDER BY id`;

async function speicherMitZweiKunden() {
  const { store: a, runner, db } = await makePgTestStore();
  await legeMandantAn(a, MANDANT);
  await legeMandantAn(a, ANDERER);
  await a.ensureTenant(MANDANT);
  await a.ensureTenant(ANDERER);
  const zeilen = async () => (await db.query(ZEILEN_SQL)).rows;
  return { a, runner, zeilen };
}

const minute = (tenantId, menge = 1, id = `ue_${tenantId}_${menge}`) => ({
  id,
  tenantId,
  callId: null,
  kind: USAGE_EVENT_KIND.VOICE_MINUTE,
  quantity: menge,
  costCents: 3,
});

const idsDerTabelle = async (zeilen) => (await zeilen()).map((zeile) => zeile.id);

test("Ein Nutzungsereignis steht nach dem Buchen mit allen Spalten in der Tabelle", async () => {
  const { a, zeilen } = await speicherMitZweiKunden();
  await a.recordUsageEventBestaetigt({
    id: "ue_alle_spalten",
    tenantId: MANDANT,
    callId: "call_x",
    numberId: "num_x",
    kind: USAGE_EVENT_KIND.NUMBER_MONTH,
    quantity: 2,
    costCents: 500,
    costMicroCents: 42,
    occurredAt: "2026-11-01T10:00:00.000Z",
  });
  assert.deepEqual(await zeilen(), [
    {
      id: "ue_alle_spalten",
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
  const { a, zeilen } = await speicherMitZweiKunden();
  await a.recordUsageEventBestaetigt(minute(MANDANT));
  const [zeile] = await zeilen();
  assert.equal(zeile.number_id, null);
  assert.equal(zeile.cost_micro_cents, null);
  assert.equal(zeile.call_id, null);
});

async function mitAusfallDerDatenbank(runner, arbeit) {
  const meldungen = mock.method(console, "error", () => {});
  const datenbank = mock.method(runner, "withClient", () => Promise.reject(new Error("db weg")));
  try {
    await arbeit();
  } finally {
    datenbank.mock.restore();
    meldungen.mock.restore();
  }
}

test("Faellt die Datenbank beim Buchen aus, erfaehrt es der Aufrufer, und das Ereignis wird beim naechsten Buchen nicht nachgeschrieben", async () => {
  const { a, runner, zeilen } = await speicherMitZweiKunden();
  await mitAusfallDerDatenbank(runner, async () => {
    await assert.rejects(a.recordUsageEventBestaetigt(minute(MANDANT, 1, "ue_verloren")), /nicht gespeichert/);
    await Promise.allSettled([a.schreibvorgaengeAbwarten()]);
  });
  assert.deepEqual(await zeilen(), []);
  await a.recordUsageEventBestaetigt(minute(MANDANT, 1, "ue_spaeter"));
  assert.deepEqual(await idsDerTabelle(zeilen), ["ue_spaeter"]);
});

async function speicherOhneSuperuser() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const ausleihen = sitzungsSperre();
  const store = makePgStore({ withClient: (arbeit) => inAusleihe(ausleihen, () => arbeit(db)) });
  await store.init();
  for (const kunde of [MANDANT, ANDERER]) await legeMandantAn(db, kunde);
  const sichtbarFuer = async (kunde) => {
    await db.query("SELECT set_config('app.current_tenant', $1, false)", [kunde]);
    return (await db.query("SELECT id, tenant_id FROM usage_event")).rows;
  };
  return { store, sichtbarFuer };
}

test("Buchen zwei Kunden gleichzeitig, sieht jeder in der Datenbank genau sein eigenes Ereignis", async () => {
  const { store, sichtbarFuer } = await speicherOhneSuperuser();

  await Promise.all([store.recordUsageEventBestaetigt(minute(MANDANT, 1, "ue_eins")), store.recordUsageEventBestaetigt(minute(ANDERER, 1, "ue_zwei"))]);

  assert.deepEqual(await sichtbarFuer(MANDANT), [{ id: "ue_eins", tenant_id: MANDANT }]);
  assert.deepEqual(await sichtbarFuer(ANDERER), [{ id: "ue_zwei", tenant_id: ANDERER }]);
});
