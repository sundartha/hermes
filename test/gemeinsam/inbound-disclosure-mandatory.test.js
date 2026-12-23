import { test } from "node:test";
import assert from "node:assert/strict";
import { makePgTestStore } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { INBOUND_NOTICES } from "../../src/i18n/inbound-notice.ts";

test("Inbound-Pflichtsatz: updateSettings verwirft NUR das Greeting ohne Marker, der Rest des Patches laeuft durch (ex GAP-14 b)", async () => {
  const { store } = await makePgTestStore();
  const before = (await store.kunde(BOOTSTRAP_TENANT_ID)).settings.greeting;
  const { changed } = await store.updateSettings(BOOTSTRAP_TENANT_ID, {
    greeting: "Hallo.",
    agentName: "Neu",
  });
  const after = (await store.kunde(BOOTSTRAP_TENANT_ID)).settings;
  assert.equal(after.greeting, before, "Greeting ohne Pflicht-Marker MUSS verworfen werden");
  assert.equal(after.agentName, "Neu", "der uebrige Patch MUSS trotzdem durchlaufen");
  assert.ok(changed.includes("agentName"), "agentName MUSS in changed stehen");
  assert.ok(!changed.includes("greeting"), "greeting DARF NICHT in changed stehen");
});

test("Inbound-Pflichtsatz: ein Greeting MIT Marker wird angenommen (Gegenprobe)", async () => {
  const { store } = await makePgTestStore();
  const withMarker = `${INBOUND_NOTICES.de} Hallo, hier spricht Hermes.`;
  const { changed } = await store.updateSettings(BOOTSTRAP_TENANT_ID, { greeting: withMarker });
  assert.equal((await store.kunde(BOOTSTRAP_TENANT_ID)).settings.greeting, withMarker);
  assert.ok(changed.includes("greeting"));
});
