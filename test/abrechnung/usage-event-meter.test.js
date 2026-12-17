import { test } from "node:test";
import assert from "node:assert/strict";
import {
  makeDefaultState,
  numbersDueForMonthMeter,
  recordUsageEvent,
} from "../../src/store/state-ops.js";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";

const TENANT_A = "tenant_a";
const TENANT_B = "tenant_b";
const NUMBER_ID_A = "num_a";
const NUMBER_ID_B = "num_b";
const MIETE_CENTS = 92;
const JANUAR = "2026-01-15T09:00:00.000Z";
const FEBRUAR = "2026-02-15T09:00:00.000Z";

test("INV(6): recordUsageEvent speichert Cents als Ganzzahl + setzt Defaults", () => {
  const s = makeDefaultState();
  const ev = recordUsageEvent(s, {
    tenantId: TENANT_A,
    callId: "call_1",
    kind: USAGE_EVENT_KIND.VOICE_MINUTE,
    quantity: 3,
    costCents: 150,
  });
  assert.match(ev.id, /^ue_/);
  assert.equal(ev.costCents, 150);
  assert.equal(Number.isInteger(ev.costCents), true, "costCents Ganzzahl");
  assert.equal(ev.stripeMeterSent, false, "frisch ungesendet");
  assert.equal(typeof ev.occurredAt, "string");
});

test("INV(6b): recordUsageEvent wirft bei unbekanntem kind (fail-closed)", () => {
  const s = makeDefaultState();
  assert.throws(
    () => recordUsageEvent(s, { tenantId: TENANT_A, kind: "fantasie", quantity: 1, costCents: 0 }),
    /unbekanntes kind/,
  );
  assert.equal(s.usageEvents.length, 0, "kein Event bei ungueltigem kind");
});

test("recordUsageEvent: callId optional (number_month-Meter ohne Call -> null)", () => {
  const s = makeDefaultState();
  const ev = recordUsageEvent(s, {
    tenantId: TENANT_A,
    kind: USAGE_EVENT_KIND.NUMBER_MONTH,
    quantity: 1,
    costCents: 500,
  });
  assert.equal(ev.callId, null);
});

test("recordUsageEvent: numberId optional (Default null, voice_minute traegt keine Nummer)", () => {
  const s = makeDefaultState();
  const ohne = recordUsageEvent(s, {
    tenantId: TENANT_A,
    callId: "call_1",
    kind: USAGE_EVENT_KIND.VOICE_MINUTE,
    quantity: 1,
    costCents: 10,
  });
  const mit = recordUsageEvent(s, {
    tenantId: TENANT_A,
    numberId: NUMBER_ID_A,
    kind: USAGE_EVENT_KIND.NUMBER_MONTH,
    quantity: 1,
    costCents: MIETE_CENTS,
  });
  assert.equal(ohne.numberId, null, "kein undefined-Drift");
  assert.equal(mit.numberId, NUMBER_ID_A);
});

test("recordUsageEvent: occurredAt vom Aufrufer wird uebernommen (Default bleibt die Uhr)", () => {
  const s = makeDefaultState();
  const vorher = new Date().toISOString();
  const gestempelt = recordUsageEvent(s, {
    tenantId: TENANT_A,
    numberId: NUMBER_ID_A,
    kind: USAGE_EVENT_KIND.NUMBER_MONTH,
    quantity: 1,
    costCents: MIETE_CENTS,
    occurredAt: JANUAR,
  });
  const default_ = recordUsageEvent(s, {
    tenantId: TENANT_A,
    callId: "call_1",
    kind: USAGE_EVENT_KIND.VOICE_MINUTE,
    quantity: 1,
    costCents: 10,
  });
  assert.equal(gestempelt.occurredAt, JANUAR, "der Aufrufer reicht seine Uhr durch");
  assert.ok(default_.occurredAt >= vorher, "ohne Argument stempelt weiterhin new Date()");
});

function seedNumber(s, { id, tenantId = TENANT_A, status = NUMBER_STATUS.ACTIVE }) {
  s.numbers.push({ id, tenantId, status, e164: null, country: "DE" });
  return id;
}

function faelligeIds(s, opts) {
  return numbersDueForMonthMeter(s, opts).map((n) => n.id);
}

test("numbersDueForMonthMeter: nur ACTIVE (provisioning/failed/released nicht faellig)", () => {
  const s = makeDefaultState();
  seedNumber(s, { id: NUMBER_ID_A });
  for (const status of [NUMBER_STATUS.PROVISIONING, NUMBER_STATUS.FAILED, NUMBER_STATUS.RELEASED])
    seedNumber(s, { id: `num_${status}`, status });

  assert.deepEqual(faelligeIds(s, { nowIso: JANUAR }), [NUMBER_ID_A]);
});

test("numbersDueForMonthMeter: tenantId filtert; null liefert alle", () => {
  const s = makeDefaultState();
  seedNumber(s, { id: NUMBER_ID_A });
  seedNumber(s, { id: NUMBER_ID_B, tenantId: TENANT_B });

  assert.deepEqual(faelligeIds(s, { nowIso: JANUAR, tenantId: TENANT_B }), [NUMBER_ID_B]);
  assert.deepEqual(faelligeIds(s, { nowIso: JANUAR }), [NUMBER_ID_A, NUMBER_ID_B]);
});

test("numbersDueForMonthMeter: Beleg im VORmonat -> wieder faellig; Beleg im selben Monat -> nicht", () => {
  const s = makeDefaultState();
  seedNumber(s, { id: NUMBER_ID_A });
  recordUsageEvent(s, {
    tenantId: TENANT_A,
    numberId: NUMBER_ID_A,
    kind: USAGE_EVENT_KIND.NUMBER_MONTH,
    quantity: 1,
    costCents: MIETE_CENTS,
    occurredAt: JANUAR,
  });

  assert.deepEqual(faelligeIds(s, { nowIso: JANUAR }), [], "im Januar bereits gebucht");
  assert.deepEqual(faelligeIds(s, { nowIso: FEBRUAR }), [NUMBER_ID_A], "im Februar wieder faellig");
});

test("numbersDueForMonthMeter: unlesbare Uhr -> leer (fail-closed, bucht nichts)", () => {
  const s = makeDefaultState();
  seedNumber(s, { id: NUMBER_ID_A });

  assert.deepEqual(faelligeIds(s, { nowIso: "kein-datum" }), []);
});

test("numbersDueForMonthMeter: Beleg OHNE numberId sperrt keine Nummer (Bestands-Beleg)", () => {
  const s = makeDefaultState();
  seedNumber(s, { id: NUMBER_ID_A });
  recordUsageEvent(s, {
    tenantId: TENANT_A,
    kind: USAGE_EVENT_KIND.NUMBER_MONTH,
    quantity: 1,
    costCents: MIETE_CENTS,
    occurredAt: JANUAR,
  });

  assert.deepEqual(faelligeIds(s, { nowIso: JANUAR }), [NUMBER_ID_A]);
});

test("numbersDueForMonthMeter: ein Beleg anderer Art mit numberId sperrt die Nummer nicht", () => {
  const s = makeDefaultState();
  seedNumber(s, { id: NUMBER_ID_A });
  recordUsageEvent(s, {
    tenantId: TENANT_A,
    numberId: NUMBER_ID_A,
    kind: USAGE_EVENT_KIND.VOICE_MINUTE,
    quantity: 1,
    costCents: MIETE_CENTS,
    occurredAt: JANUAR,
  });

  assert.deepEqual(faelligeIds(s, { nowIso: JANUAR }), [NUMBER_ID_A]);
});

test("numbersDueForMonthMeter: ein Beleg ohne numberId sperrt keine Nummer ohne Id", () => {
  const s = makeDefaultState();
  seedNumber(s, { id: null });
  seedNumber(s, { id: undefined });
  recordUsageEvent(s, {
    tenantId: TENANT_A,
    kind: USAGE_EVENT_KIND.NUMBER_MONTH,
    quantity: 1,
    costCents: MIETE_CENTS,
    occurredAt: JANUAR,
  });

  assert.equal(numbersDueForMonthMeter(s, { nowIso: JANUAR }).length, 2);
});
