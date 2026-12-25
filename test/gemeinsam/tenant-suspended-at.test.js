import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";

const KUNDE = "user_susp";
const UNBEKANNT = "user_susp_unbekannt";
const ERSTE_SPERRE = "2026-01-01T00:00:00.000Z";
const SPAETER = "2026-02-02T00:00:00.000Z";

async function speicherMitKunde(t) {
  const { store, runner } = await makePgTestStore();
  await legeMandantAn(store, KUNDE);
  mock.timers.enable({ apis: ["Date"], now: new Date(ERSTE_SPERRE) });
  t.after(() => mock.timers.reset());
  return { store, runner };
}

async function sperrzeitNachNeustart(runner, tenantId) {
  const neu = makePgStore(runner);
  await neu.init();
  return neu.tenantSuspendedAt(tenantId);
}

test("Sperrzeit: erneutes Sperren behaelt den ersten Zeitpunkt, auch nach einem Neustart", async (t) => {
  const { store, runner } = await speicherMitKunde(t);
  await store.setSuspendedAtIfAbsent(KUNDE);
  assert.equal(await store.tenantSuspendedAt(KUNDE), ERSTE_SPERRE);

  mock.timers.setTime(Date.parse(SPAETER));
  await store.setSuspendedAtIfAbsent(KUNDE);

  assert.equal(await store.tenantSuspendedAt(KUNDE), ERSTE_SPERRE, "die laufende Sperre beginnt nicht neu");
  assert.equal(await sperrzeitNachNeustart(runner, KUNDE), ERSTE_SPERRE, "der erste Zeitpunkt steht in der Datenbank");
});

test("Sperrzeit: nach dem Aufheben ist sie leer, zweimal aufheben schadet nicht, eine neue Sperre beginnt neu", async (t) => {
  const { store, runner } = await speicherMitKunde(t);
  await store.setSuspendedAtIfAbsent(KUNDE);
  await store.clearSuspendedAt(KUNDE);
  assert.equal(await sperrzeitNachNeustart(runner, KUNDE), null);
  await store.clearSuspendedAt(KUNDE);
  assert.equal(await store.tenantSuspendedAt(KUNDE), null);

  mock.timers.setTime(Date.parse(SPAETER));
  await store.setSuspendedAtIfAbsent(KUNDE);
  assert.equal(await store.tenantSuspendedAt(KUNDE), SPAETER);
});

test("Sperrzeit: ein nie gesperrter Kunde hat auch nach einem Neustart keine", async (t) => {
  const { runner } = await speicherMitKunde(t);
  assert.equal(await sperrzeitNachNeustart(runner, KUNDE), null);
});

test("Sperrzeit: Sperren und Aufheben eines unbekannten Kunden wirft nicht und legt keine Sperrzeit an", async (t) => {
  const { store } = await speicherMitKunde(t);
  await store.setSuspendedAtIfAbsent(UNBEKANNT);
  await store.clearSuspendedAt(UNBEKANNT);
  await store.setSuspendedAtIfAbsent(UNBEKANNT);
  assert.equal(await store.tenantSuspendedAt(UNBEKANNT), null);
  assert.equal(await store.tenantSuspendedAt(KUNDE), null, "ein anderer Kunde bleibt ungesperrt");
});
