import { test } from "node:test";
import assert from "node:assert/strict";
import { seedState } from "../helpers.js";
import { oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";
import { saeeBestand } from "../gemeinsam/testdatenbank-bestand.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { selfServicePatch } from "../../src/kundenkonto/self-service.js";

const OWNER = "Jonas Beispiel";

const { db } = await oeffneFassadeAufTestdatenbank();
await saeeBestand(db, seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: OWNER }] }));

test("AL-P12-3 selfServicePatch: allowCallMemory landet in rejected, nie in clean", () => {
  const { clean, rejected } = selfServicePatch({ allowCallMemory: true }, {});
  assert.equal("allowCallMemory" in clean, false, "kein Self-Service-Schreibpfad");
  assert.ok(rejected.includes("allowCallMemory"));
});

test("AL-P12-4 pg: allowCallMemory ueberlebt den Neustart", async () => {
  const { makePgTestStore } = await import("../pg-helpers.js");
  const { makePgStore } = await import("../../src/store/pg.js");
  const { store, runner } = await makePgTestStore();
  assert.equal(
    (await store.kunde(BOOTSTRAP_TENANT_ID)).settings.allowCallMemory,
    false,
    "frischer Owner-Bucket traegt den Default false",
  );
  const { changed } = await store.updateSettings(BOOTSTRAP_TENANT_ID, { allowCallMemory: true });
  assert.ok(changed.includes("allowCallMemory"));

  const reopened = makePgStore(runner);
  await reopened.init();
  assert.equal(
    (await reopened.kunde(BOOTSTRAP_TENANT_ID)).settings.allowCallMemory,
    true,
    "true steht in der Datenbank und gilt nach dem Neustart weiter",
  );
});
