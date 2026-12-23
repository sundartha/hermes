import { test } from "node:test";
import assert from "node:assert/strict";
import { makePgTestStore } from "../pg-helpers.js";
import { makePgStore } from "../../src/store/pg.js";
import { defaultSettings } from "../../src/store.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

test("Default true (Bestandsverhalten) in defaultSettings()", () => {
  assert.equal(defaultSettings().smsSummaryOptIn, true);
});

test("pg: frischer Owner-Bucket traegt den Default true", async () => {
  const { store } = await makePgTestStore();
  assert.equal((await store.kunde(BOOTSTRAP_TENANT_ID)).settings.smsSummaryOptIn, true);
});

test("pg: smsSummaryOptIn round-trippt (set false -> save -> reopen -> false), M1", async () => {
  const { store, runner } = await makePgTestStore();
  const { changed } = await store.updateSettings(BOOTSTRAP_TENANT_ID, { smsSummaryOptIn: false });
  assert.ok(changed.includes("smsSummaryOptIn"), "Key ist in der updateSettings-Whitelist");
  await store.save();
  const reopened = makePgStore(runner);
  await reopened.init();
  assert.equal(
    (await reopened.kunde(BOOTSTRAP_TENANT_ID)).settings.smsSummaryOptIn,
    false,
    "false ueberlebt den Reopen (Spalte + hydrate/flush gemappt)",
  );
});

test("updateSettings: Nicht-Boolean wird abgelehnt (Typcheck), Default bleibt", async () => {
  const { store } = await makePgTestStore();
  await store.updateSettings(BOOTSTRAP_TENANT_ID, { smsSummaryOptIn: "nein" });
  assert.equal(
    (await store.kunde(BOOTSTRAP_TENANT_ID)).settings.smsSummaryOptIn,
    true,
    "String abgelehnt (typeof-Check) -> Default true bleibt",
  );
});
