import { test } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { makePgTestStore } from "../pg-helpers.js";
import { saeeBestand } from "./testdatenbank-bestand.js";

const AT = "2026-01-01T00:00:00Z";

function freshState() {
  return seedState({
    calls: [
      seedCall({
        id: "call1",
        status: "completed",
        summary: "Zusammenfassung 1",
        actionItemIds: ["ai1"],
        transcript: [{ role: "agent", text: "Hallo", at: AT }],
      }),
      seedCall({
        id: "call2",
        status: "completed",
        summary: "Zusammenfassung 2",
        transcript: [{ role: "caller", text: "Geheim", at: AT }],
      }),
    ],
    actionItems: [
      { id: "ai1", callId: "call1", text: "Rueckruf", type: "todo", done: false, createdAt: AT },
    ],
  });
}

test("Nach dem Loeschen des Gespraechsverlaufs liest man den Anruf ohne Transkript, seine Zusammenfassung bleibt", async () => {
  const { store, db } = await makePgTestStore();
  await saeeBestand(db, freshState());
  await store.init();
  await store.purgeTranscript("call1");
  const got = await store.leseCallUngebunden("call1");
  assert.deepEqual(got.transcript, [], "Lesepfad (API/MCP) liefert leeres Transkript");
  assert.equal(got.summary, "Zusammenfassung 1", "Summary ueberlebt at rest");
  assert.equal((await store.leseCallUngebunden("call2")).transcript.length, 1);
});
