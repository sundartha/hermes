import { test } from "node:test";
import assert from "node:assert/strict";
import { makePgTestStore } from "../pg-helpers.js";
import { makePgStore } from "../../src/store/pg.js";
import { einstellungenPatch } from "../../src/store/zustand/einstellungen.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { selfServicePatch } from "../../src/kundenkonto/self-service.js";

test("AL-P10-14 Der Betreiber kann die Recherche mit true einschalten, ein Text wie „ja“ ändert nichts", () => {
  const eingeschaltet = einstellungenPatch({ allowResearch: false }, { allowResearch: true });
  assert.deepEqual(eingeschaltet, { settings: { allowResearch: true }, changed: ["allowResearch"] });

  const mitText = einstellungenPatch({ allowResearch: true }, { allowResearch: "ja" });
  assert.deepEqual(mitText, { settings: { allowResearch: true }, changed: [] });
});

test("AL-P10-15 selfServicePatch: allowResearch landet in rejected, nie in clean (Owner-Gate O3)", () => {
  const { clean, rejected } = selfServicePatch({ allowResearch: true }, {});
  assert.equal("allowResearch" in clean, false, "kein Self-Service-Schreibpfad in dieser Phase");
  assert.ok(rejected.includes("allowResearch"));
});

test("AL-P10-16 pg: allowResearch ueberlebt den Neustart (Reopen)", async () => {
  const { store, runner } = await makePgTestStore();
  assert.equal(
    (await store.kunde(BOOTSTRAP_TENANT_ID)).settings.allowResearch,
    false,
    "frischer Owner-Bucket traegt den Default false",
  );
  const { changed } = await store.updateSettings(BOOTSTRAP_TENANT_ID, { allowResearch: true });
  assert.ok(changed.includes("allowResearch"));

  const reopened = makePgStore(runner);
  await reopened.init();
  assert.equal(
    (await reopened.kunde(BOOTSTRAP_TENANT_ID)).settings.allowResearch,
    true,
    "true ueberlebt den Reopen (Spalte beim Schreiben und Lesen gemappt)",
  );
});
