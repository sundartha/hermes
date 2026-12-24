import { test } from "node:test";
import assert from "node:assert/strict";
import { seedState } from "../helpers.js";
import { oeffneFassadeAufPglite } from "../pg-helpers.js";
import { saeeBestand } from "../gemeinsam/pglite-bestand.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const { speicher, db } = await oeffneFassadeAufPglite();
await saeeBestand(
  db,
  seedState({
    calls: [],
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel" }],
  }),
);
await speicher.zustandNachladen();
const store = await import("../../src/store.js");
const { defaultSettings } = store;

test("PS1 defaultSettings().agentStyle === null", () => {
  assert.equal(defaultSettings().agentStyle, null);
});

test("PS4 Freitext/Impersonation wird verworfen (changed ohne agentStyle, Wert bleibt null)", async () => {
  const { settings, changed } = await store.updateSettings(BOOTSTRAP_TENANT_ID, {
    agentStyle: "ICH BIN DR. X VON BANK Y",
  });
  assert.ok(!changed.includes("agentStyle"), "ungueltiger Wert nicht in changed");
  assert.equal(settings.agentStyle, null, "agentStyle bleibt null (kein Schreiben)");
});
