import { test } from "node:test";
import assert from "node:assert/strict";
import { provisionNumber } from "../../src/nummern/eingang.ts";
import {
  makeDefaultState,
  registerTenant,
  requestNumber,
  findNumber,
} from "../../src/store/state-ops.js";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { fakeProvisioner } from "../helpers.js";

const CAPS = { maxNumbers: 5, maxNumbersPerTenant: 1 };
const ARGS = { countryCode: "US", connectionId: "conn_1" };

function seedRequested() {
  const s = makeDefaultState();
  registerTenant(s, "t_user1");
  const { number } = requestNumber(s, { tenantId: "t_user1", ...CAPS }).wert;
  return { s, numberId: number.id };
}

test("happy path: search -> order -> active mit e164 + providerNumberId (kein configure)", async () => {
  const { s, numberId } = seedRequested();
  const prov = fakeProvisioner();
  const result = await provisionNumber(s, { provisioner: prov }, { numberId, ...ARGS });
  assert.equal(result.status, NUMBER_STATUS.ACTIVE);
  assert.equal(result.e164, "+12025550101");
  assert.equal(result.providerNumberId, "num_ext_1");
  assert.deepEqual(prov.log, ["search:US", `order:+12025550101:hermes-${numberId}`]);
  assert.ok(!prov.log.some((l) => l.startsWith("configure")), "kein configure-Aufruf");
  assert.equal(prov.orderCalls.at(-1).connectionId, "conn_1");
  assert.ok(s.numberAssignments.find((a) => a.numberId === numberId && !a.releasedAt));
});

test("search liefert nichts -> failed, KEIN Order, KEIN Release (kein Geld)", async () => {
  const { s, numberId } = seedRequested();
  const prov = fakeProvisioner({
    async searchNumbers() {
      return [];
    },
  });
  await assert.rejects(
    () => provisionNumber(s, { provisioner: prov }, { numberId, ...ARGS }),
    /keine kaufbare Nummer/,
  );
  assert.equal(findNumber(s, numberId).status, NUMBER_STATUS.FAILED);
  assert.ok(!prov.log.includes("release:num_ext_1"));
  assert.equal(s.numberAssignments.length, 0);
});

test("order wirft -> failed, KEIN Release (Kauf nicht zustande gekommen)", async () => {
  const { s, numberId } = seedRequested();
  const prov = fakeProvisioner({
    async orderNumber() {
      throw new Error("HTTP 402");
    },
  });
  await assert.rejects(
    () => provisionNumber(s, { provisioner: prov }, { numberId, ...ARGS }),
    /HTTP 402/,
  );
  assert.equal(findNumber(s, numberId).status, NUMBER_STATUS.FAILED);
  assert.ok(!prov.log.some((l) => l.startsWith("release")));
});

test("search liefert nichts -> die Fehlermeldung nennt das gesuchte Land", async () => {
  const { s, numberId } = seedRequested();
  const prov = fakeProvisioner({
    async searchNumbers() {
      return [];
    },
  });
  await assert.rejects(
    () => provisionNumber(s, { provisioner: prov }, { numberId, ...ARGS }),
    { message: "provisionNumber: keine kaufbare Nummer fuer US verfuegbar" },
  );
});
