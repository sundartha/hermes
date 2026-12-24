import { test } from "node:test";
import assert from "node:assert/strict";
import {
  makeDefaultState,
  numbersDueForMonthMeter,
} from "../../src/store/state-ops.js";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";

const TENANT_A = "tenant_a";
const TENANT_B = "tenant_b";
const NUMBER_ID_A = "num_a";
const NUMBER_ID_B = "num_b";
const MIETE_CENTS = 92;
const JANUAR = "2026-01-15T09:00:00.000Z";
const FEBRUAR = "2026-02-15T09:00:00.000Z";

async function speicher() {
  const { store, db } = await makePgTestStore();
  await legeMandantAn(store, TENANT_A);
  await store.ensureTenant(TENANT_A);
  await store.drainFlushes();
  const zeilen = async () => (await db.query("SELECT * FROM usage_event ORDER BY id")).rows;
  const bekannt = new Set();
  async function buchen(eingabe) {
    await store.recordUsageEventBestaetigt(eingabe);
    const neu = (await zeilen()).filter((zeile) => !bekannt.has(zeile.id));
    assert.equal(neu.length, 1, "genau eine neue Zeile in usage_event");
    bekannt.add(neu[0].id);
    return neu[0];
  }
  return { store, buchen, zeilen };
}

test("INV(6): ein gebuchtes Nutzungsereignis steht mit Cents als Ganzzahl und Defaults in der Tabelle", async () => {
  const { buchen } = await speicher();
  const zeile = await buchen({
    tenantId: TENANT_A,
    callId: "call_1",
    kind: USAGE_EVENT_KIND.VOICE_MINUTE,
    quantity: 3,
    costCents: 150,
  });
  assert.match(zeile.id, /^ue_/);
  assert.equal(Number(zeile.cost_cents), 150);
  assert.equal(Number.isInteger(Number(zeile.cost_cents)), true, "costCents Ganzzahl");
  assert.equal(zeile.stripe_meter_sent, false, "frisch ungesendet");
  assert.equal(typeof zeile.occurred_at, "string");
});

test("INV(6b): Buchen mit unbekanntem kind scheitert und schreibt nichts (fail-closed)", async () => {
  const { store, zeilen } = await speicher();
  await assert.rejects(
    async () => store.recordUsageEventBestaetigt({ tenantId: TENANT_A, kind: "fantasie", quantity: 1, costCents: 0 }),
    /unbekanntes kind/,
  );
  await store.drainFlushes();
  assert.deepEqual(await zeilen(), [], "kein Event bei ungueltigem kind");
});

test("Buchen: callId optional (number_month-Meter ohne Call -> null)", async () => {
  const { buchen } = await speicher();
  const zeile = await buchen({
    tenantId: TENANT_A,
    kind: USAGE_EVENT_KIND.NUMBER_MONTH,
    quantity: 1,
    costCents: 500,
  });
  assert.equal(zeile.call_id, null);
});

test("Buchen: numberId optional (Default null, voice_minute traegt keine Nummer)", async () => {
  const { buchen } = await speicher();
  const ohne = await buchen({
    tenantId: TENANT_A,
    callId: "call_1",
    kind: USAGE_EVENT_KIND.VOICE_MINUTE,
    quantity: 1,
    costCents: 10,
  });
  const mit = await buchen({
    tenantId: TENANT_A,
    numberId: NUMBER_ID_A,
    kind: USAGE_EVENT_KIND.NUMBER_MONTH,
    quantity: 1,
    costCents: MIETE_CENTS,
  });
  assert.equal(ohne.number_id, null, "kein undefined-Drift");
  assert.equal(mit.number_id, NUMBER_ID_A);
});

test("Buchen: occurredAt vom Aufrufer wird uebernommen (Default bleibt die Uhr)", async () => {
  const { buchen } = await speicher();
  const vorher = new Date().toISOString();
  const gestempelt = await buchen({
    tenantId: TENANT_A,
    numberId: NUMBER_ID_A,
    kind: USAGE_EVENT_KIND.NUMBER_MONTH,
    quantity: 1,
    costCents: MIETE_CENTS,
    occurredAt: JANUAR,
  });
  const default_ = await buchen({
    tenantId: TENANT_A,
    callId: "call_1",
    kind: USAGE_EVENT_KIND.VOICE_MINUTE,
    quantity: 1,
    costCents: 10,
  });
  assert.equal(gestempelt.occurred_at, JANUAR, "der Aufrufer reicht seine Uhr durch");
  assert.ok(default_.occurred_at >= vorher, "ohne Argument stempelt weiterhin new Date()");
});

function seedNumber(s, { id, tenantId = TENANT_A, status = NUMBER_STATUS.ACTIVE }) {
  s.numbers.push({ id, tenantId, status, e164: null, country: "DE" });
  return id;
}

function faelligeIds(s, { belege = [], ...opts }) {
  return numbersDueForMonthMeter(s, { ...opts, belege }).map((n) => n.id);
}

test("numbersDueForMonthMeter: nur ACTIVE (provisioning/failed/released nicht faellig)", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  seedNumber(s, { id: NUMBER_ID_A });
  for (const status of [NUMBER_STATUS.PROVISIONING, NUMBER_STATUS.FAILED, NUMBER_STATUS.RELEASED])
    seedNumber(s, { id: `num_${status}`, status });

  assert.deepEqual(faelligeIds(s, { nowIso: JANUAR }), [NUMBER_ID_A]);
});

test("numbersDueForMonthMeter: tenantId filtert; null liefert alle", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  seedNumber(s, { id: NUMBER_ID_A });
  seedNumber(s, { id: NUMBER_ID_B, tenantId: TENANT_B });

  assert.deepEqual(faelligeIds(s, { nowIso: JANUAR, tenantId: TENANT_B }), [NUMBER_ID_B]);
  assert.deepEqual(faelligeIds(s, { nowIso: JANUAR }), [NUMBER_ID_A, NUMBER_ID_B]);
});

test("numbersDueForMonthMeter: Beleg im VORmonat -> wieder faellig; Beleg im selben Monat -> nicht", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  seedNumber(s, { id: NUMBER_ID_A });
  const belege = [{ numberId: NUMBER_ID_A, occurredAt: JANUAR }];

  assert.deepEqual(faelligeIds(s, { nowIso: JANUAR, belege }), [], "im Januar bereits gebucht");
  assert.deepEqual(faelligeIds(s, { nowIso: FEBRUAR, belege }), [NUMBER_ID_A], "im Februar wieder faellig");
});

test("numbersDueForMonthMeter: unlesbare Uhr -> leer (fail-closed, bucht nichts)", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  seedNumber(s, { id: NUMBER_ID_A });

  assert.deepEqual(faelligeIds(s, { nowIso: "kein-datum" }), []);
});
