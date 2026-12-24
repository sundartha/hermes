import { test } from "node:test";
import assert from "node:assert/strict";
import {
  makeDefaultState,
  registerTenant,
  requestNumber,
  findNumber,
} from "../../src/store/state-ops.js";
import { numberStatusFor, activeNumberFor } from "../../src/store/views.ts";

const CAPS = { maxNumbers: 5, maxNumbersPerTenant: 1 };
const TENANT = "t_user1";
const aktivieren = (s, numberId, { e164, providerNumberId }) =>
  Object.assign(findNumber(s, numberId), { status: "active", e164, providerNumberId });
const scheitern = (s, numberId) => Object.assign(findNumber(s, numberId), { status: "failed" });
const IN_EINRICHTUNG = "eine angeforderte Nummer wird sofort als provisioning angezeigt";

function seedInEinrichtung(tenantId = TENANT) {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(s, tenantId);
  const { number } = requestNumber(s, { tenantId, ...CAPS }).wert;
  assert.equal(number.status, "provisioning", IN_EINRICHTUNG);
  return { s, numberId: number.id };
}

test("numberStatusFor: angeforderte Nummer -> 'provisioning'", () => {
  const { s } = seedInEinrichtung();
  assert.equal(numberStatusFor(s, TENANT), "provisioning", IN_EINRICHTUNG);
});

test("numberStatusFor: active -> 'active' + activeNumberFor liefert die e164", () => {
  const { s, numberId } = seedInEinrichtung();
  aktivieren(s, numberId, { e164: "+4915799990001", providerNumberId: "num_ext_1" });
  assert.equal(numberStatusFor(s, TENANT), "active");
  assert.equal(activeNumberFor(s, TENANT), "+4915799990001");
});

test("numberStatusFor: kein Eintrag fuer den Tenant -> 'none'", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(s, TENANT);
  assert.equal(numberStatusFor(s, TENANT), "none");
});

test("numberStatusFor: fremde aktive Nummer -> 'none' (fail-closed, kein Leck)", () => {
  const { s, numberId } = seedInEinrichtung("t_owner");
  aktivieren(s, numberId, { e164: "+4915700000009", providerNumberId: "num_owner" });
  assert.equal(numberStatusFor(s, "t_stranger"), "none");
  assert.equal(activeNumberFor(s, "t_stranger"), "");
});

test("numberStatusFor: globaler Cap-Skip -> 'blocked' (Fix B)", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(s, "a");
  registerTenant(s, "b");
  const caps = { maxNumbers: 1, maxNumbersPerTenant: 1 };
  requestNumber(s, { tenantId: "a", ...caps });
  requestNumber(s, { tenantId: "b", ...caps });
  assert.equal(numberStatusFor(s, "b"), "blocked");
});

test("numberStatusFor: eine spaeter aktive Nummer ueberlagert den Skip-Marker (Invariante 3)", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(s, "a");
  registerTenant(s, "b");
  const tight = { maxNumbers: 1, maxNumbersPerTenant: 1 };
  requestNumber(s, { tenantId: "a", ...tight });
  requestNumber(s, { tenantId: "b", ...tight });
  assert.equal(numberStatusFor(s, "b"), "blocked");
  const { number } = requestNumber(s, { tenantId: "b", maxNumbers: 5, maxNumbersPerTenant: 1 }).wert;
  assert.equal(number.status, "provisioning", IN_EINRICHTUNG);
  aktivieren(s, number.id, { e164: "+4915799990003", providerNumberId: "num_b" });
  assert.equal(numberStatusFor(s, "b"), "active");
});

test("numberStatusFor: failed -> 'failed' (Fix C, statt stillem Rueckfall auf 'none')", () => {
  const { s, numberId } = seedInEinrichtung();
  scheitern(s, numberId);
  assert.equal(numberStatusFor(s, TENANT), "failed");
});

test("numberStatusFor: Retry nach 'failed' legt eine frische Nummer an, die 'failed' ueberdeckt", () => {
  const { s, numberId } = seedInEinrichtung();
  scheitern(s, numberId);
  requestNumber(s, { tenantId: TENANT, ...CAPS });
  assert.equal(numberStatusFor(s, TENANT), "provisioning", IN_EINRICHTUNG);
});

test("numberStatusFor: 'failed' hat Vorrang vor gleichzeitigem globalem Cap-Skip (reale Nummer schlaegt den Skip-Marker)", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(s, "a");
  registerTenant(s, "b");
  const { number } = requestNumber(s, { tenantId: "b", maxNumbers: 5, maxNumbersPerTenant: 1 }).wert;
  assert.equal(number.status, "provisioning", IN_EINRICHTUNG);
  scheitern(s, number.id);
  requestNumber(s, { tenantId: "a", maxNumbers: 1, maxNumbersPerTenant: 1 });
  const retry = requestNumber(s, { tenantId: "b", maxNumbers: 1, maxNumbersPerTenant: 1 });
  assert.equal(retry.ok, false);
  assert.equal(retry.fehler, "global_cap");
  assert.equal(numberStatusFor(s, "b"), "failed");
});

function zustandMitTausch() {
  return {
    numbers: [
      { id: "n_alt", tenantId: "t_a", status: "active", e164: "+4930111111" },
      { id: "n_neu", tenantId: "t_a", status: "active", e164: "+4930222222" },
    ],
    provisioningJobs: [{ kind: "number_swap", numberId: "n_neu", idempotencyKey: "tausch_n_alt" }],
  };
}

test("activeNumberFor: bei laufendem Tausch gewinnt die Ersatznummer vor der alten", () => {
  assert.equal(activeNumberFor(zustandMitTausch(), "t_a"), "+4930222222");
});

test("activeNumberFor: ohne Tausch gewinnt die erste aktive Nummer", () => {
  const s = zustandMitTausch();
  s.provisioningJobs = [];
  assert.equal(activeNumberFor(s, "t_a"), "+4930111111");
});

test("activeNumberFor: Ersatznummer vor der alten, unbeteiligte aktive Nummer dazwischen -> Ersatznummer", () => {
  const s = {
    numbers: [
      { id: "n_neu", tenantId: "t_a", status: "active", e164: "+4930222222" },
      { id: "n_fremd", tenantId: "t_a", status: "active", e164: "+4930333333" },
      { id: "n_alt", tenantId: "t_a", status: "active", e164: "+4930111111" },
    ],
    provisioningJobs: [{ kind: "number_swap", numberId: "n_neu", idempotencyKey: "tausch_n_alt" }],
  };
  s.numbers.unshift({ id: "n_vorn", tenantId: "t_a", status: "active", e164: "+4930444444" });
  assert.equal(activeNumberFor(s, "t_a"), "+4930222222");
});

test("numberStatusFor: eigene freigegebene Nummer -> 'none', nicht 'failed'", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(s, TENANT);
  s.numbers.push({ id: "n_rel", tenantId: TENANT, status: "released", e164: "+4915700000010" });
  assert.equal(numberStatusFor(s, TENANT), "none");
});

test("numberStatusFor: eigene freigegebene Nummer bei globalem Cap-Skip -> 'blocked', nicht 'failed'", () => {
  const s = { ...makeDefaultState(), numbers: [], numberAssignments: [], provisioningJobs: [] };
  registerTenant(s, TENANT);
  s.numbers.push({ id: "n_rel", tenantId: TENANT, status: "released", e164: "+4915700000010" });
  s.tenants.find((t) => t.id === TENANT).numberProvisionSkipReason = "global_cap";
  assert.equal(numberStatusFor(s, TENANT), "blocked");
});

test("activeNumberFor: Ersatznummer eines anderen Tenants wird nicht ausgeliefert", () => {
  const s = {
    numbers: [
      { id: "n_fremd_neu", tenantId: "t_b", status: "active", e164: "+4930555555" },
      { id: "n_alt", tenantId: "t_a", status: "active", e164: "+4930111111" },
    ],
    provisioningJobs: [
      { kind: "number_swap", numberId: "n_fremd_neu", idempotencyKey: "tausch_n_x" },
    ],
  };
  assert.equal(activeNumberFor(s, "t_a"), "+4930111111");
});

test("activeNumberFor: noch nicht aktive Ersatznummer wird nicht ausgeliefert", () => {
  const s = {
    numbers: [
      { id: "n_neu", tenantId: "t_a", status: "provisioning", e164: "+4930222222" },
      { id: "n_alt", tenantId: "t_a", status: "active", e164: "+4930111111" },
    ],
    provisioningJobs: [{ kind: "number_swap", numberId: "n_neu", idempotencyKey: "tausch_n_alt" }],
  };
  assert.equal(activeNumberFor(s, "t_a"), "+4930111111");
});

test("activeNumberFor: leerer Nummerneintrag bei Tauschauftrag ohne Nummer bricht nicht ab", () => {
  const s = {
    numbers: [{ id: "n_alt", tenantId: "t_a", status: "active", e164: "+4930111111" }, null],
    provisioningJobs: [{ kind: "number_swap", idempotencyKey: "tausch_n_alt" }],
  };
  assert.equal(activeNumberFor(s, "t_a"), "+4930111111");
});
