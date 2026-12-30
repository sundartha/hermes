import assert from "node:assert/strict";
import { test } from "node:test";

const { KOSTENPROFIL } = await import("../../src/begriffe/kostenarten.ts");
const { BOOTSTRAP_TENANT_ID, makePgStore, makePgTestStore } = await import("../pg-helpers.js");

const ABSENDER = "+4930555000330";
const ZIEL = "+4915112349941";

function eigenerAnruf(store) {
  const call = store.createCall({
    direction: "outbound",
    from: ABSENDER,
    to: ZIEL,
    goal: "Test",
    tenantId: BOOTSTRAP_TENANT_ID,
    provider: "telnyx",
  });
  return Object.assign(call, {
    status: "active",
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    answeredAt: "2026-01-01T00:00:00.000Z",
  });
}

async function zeileLoeschen(runner, id) {
  await runner.withClient(async (client) => {
    await client.query(`SELECT set_config('app.current_tenant', $1, false)`, [BOOTSTRAP_TENANT_ID]);
    await client.query("DELETE FROM call WHERE id = $1", [id]);
  });
}

async function mitEigenemAnruf() {
  const { runner } = await makePgTestStore();
  const a = makePgStore(runner);
  await a.init();
  const call = eigenerAnruf(a);
  await a.persistCall(call.id);
  return { a, call, runner };
}

test("5271-2: hat eine andere Instanz einen eigenen Anruf beendet, fehlt er in aktiveAnrufeAlle", async () => {
  const { a, call, runner } = await mitEigenemAnruf();
  const andere = makePgStore(runner);
  await andere.init();
  await andere.endCallRecord(call.id, "completed");
  assert.deepEqual(await a.aktiveAnrufeAlle(), []);
});

test("5271-3: ein eigener Anruf ohne Zeile fehlt in aktiveAnrufeAlle", async () => {
  const { a, call, runner } = await mitEigenemAnruf();
  await zeileLoeschen(runner, call.id);
  assert.deepEqual(await a.aktiveAnrufeAlle(), []);
});

test("6579: aktiveAnrufeAlle nennt jeden laufenden Anruf der Datenbank genau einmal und keinen, den nur diese Instanz noch kennt", async () => {
  const { runner } = await makePgTestStore();
  const a = makePgStore(runner);
  await a.init();
  const [gespeichert, nurHier, beendet] = [eigenerAnruf(a), eigenerAnruf(a), eigenerAnruf(a)];
  await a.schreibvorgaengeAbwarten();
  await zeileLoeschen(runner, nurHier.id);
  await zeileLoeschen(runner, beendet.id);
  Object.assign(beendet, { status: "completed" });
  assert.deepEqual(
    (await a.aktiveAnrufeAlle()).map((eintrag) => eintrag.id).sort(),
    [gespeichert.id],
  );
});
