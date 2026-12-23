import { test } from "node:test";
import assert from "node:assert/strict";
import { makePgTestStore } from "../pg-helpers.js";
import { makePgStore } from "../../src/store/pg.js";
import { defaultSettings } from "../../src/store.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

test("pg: frischer Owner-Bucket traegt agentStyle null (Default)", async () => {
  assert.equal(defaultSettings().agentStyle, null);
  const { store } = await makePgTestStore();
  assert.equal((await store.kunde(BOOTSTRAP_TENANT_ID)).settings.agentStyle, null);
});

test("pg: agentStyle round-trippt (set -> save -> reopen)", async () => {
  const { store, runner } = await makePgTestStore();
  const { changed } = await store.updateSettings(BOOTSTRAP_TENANT_ID, {
    agentStyle: "formell-professionell",
  });
  assert.ok(changed.includes("agentStyle"), "Key in der updateSettings-Whitelist");
  await store.save();
  const reopened = makePgStore(runner);
  await reopened.init();
  assert.equal(
    (await reopened.kunde(BOOTSTRAP_TENANT_ID)).settings.agentStyle,
    "formell-professionell",
    "Stil ueberlebt den Reopen (Spalte + hydrate/flush gemappt)",
  );
});

test("pg: Freitext wird abgelehnt (Katalog-Check), agentStyle bleibt null", async () => {
  const { store } = await makePgTestStore();
  await store.updateSettings(BOOTSTRAP_TENANT_ID, { agentStyle: "DR. X VON BANK Y" });
  assert.equal((await store.kunde(BOOTSTRAP_TENANT_ID)).settings.agentStyle, null);
});
