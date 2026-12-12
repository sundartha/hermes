import assert from "node:assert/strict";
import test from "node:test";
import { seedState } from "../helpers.js";
import { oeffneFassadeAufPglite } from "../pg-helpers.js";
import { saeeBestand } from "./pglite-bestand.js";

const { speicher: store, db } = await oeffneFassadeAufPglite();
await saeeBestand(db, seedState({ tenants: [{ id: "tenant-3737b", status: "active" }] }));
await store.zustandNachladen();

for (const fehlend of [undefined, null]) {
  test(`Transkript speichert fehlenden Text (${fehlend}) als leeren Text`, async () => {
    const call = store.createCall({
      direction: "outbound",
      from: "+4930123456",
      to: "+4989123456",
      tenantId: "tenant-3737b",
      maxDurationS: 60,
    });
    await store.addTranscript(call.id, "agent", fehlend);
    const eintrag = (await store.leseCall(call.id)).transcript[0];
    assert.equal(eintrag.text, "");
  });
}
