import { test } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from ".././helpers.js";
import { makePgTestStore } from "../pg-helpers.js";
import { saeeBestand } from "./testdatenbank-bestand.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const AT = "2026-01-01T00:00:00Z";
const OTHER = "other";

function freshState() {
  const s = seedState({
    calls: [
      seedCall({
        id: "call_owner1",
        tenantId: BOOTSTRAP_TENANT_ID,
        status: "completed",
        summary: "Zusammenfassung 1",
        actionItemIds: ["ai1"],
        transcript: [
          { role: "agent", text: "Hallo", at: AT },
          { role: "caller", text: "Geheim", at: AT },
        ],
      }),
      seedCall({
        id: "call_owner2",
        tenantId: BOOTSTRAP_TENANT_ID,
        status: "completed",
        transcript: [],
      }),
      seedCall({
        id: "call_other",
        tenantId: OTHER,
        status: "completed",
        transcript: [{ role: "caller", text: "Fremd", at: AT }],
      }),
    ],
    actionItems: [
      {
        id: "ai1",
        callId: "call_owner1",
        text: "Rueckruf",
        type: "todo",
        done: false,
        createdAt: AT,
      },
      {
        id: "ai_other",
        callId: "call_other",
        text: "Fremd-Item",
        type: "todo",
        done: false,
        createdAt: AT,
      },
    ],
    notifications: [
      { id: "nt1", title: "Owner-Notif", body: "", callId: "call_owner1", at: AT },
      { id: "nt_other", title: "Fremd-Notif", body: "", callId: "call_other", at: AT },
      { id: "nt_general", title: "Allgemein", body: "", callId: null, at: AT },
    ],
  });
  s.usage = {
    [BOOTSTRAP_TENANT_ID]: { inputTokens: 0, outputTokens: 0, costCents: 400, costMicroCentsRem: 0, calls: 2 },
  };
  return s;
}

test("json-Persistenz: eraseTenantData(owner) loescht Owner-Calls, Verbrauch + Calendar bleiben", async () => {
  const { store, db } = await makePgTestStore();
  const bestand = freshState();
  bestand.tenants = [...(bestand.tenants ?? []), { id: OTHER, status: "active" }];
  bestand.notifications = bestand.notifications.filter((n) => n.callId);
  delete bestand.usage[BOOTSTRAP_TENANT_ID].costMicroCentsRem;
  await saeeBestand(db, bestand);
  await store.init();
  const verbrauchVorher = (await store.usageOf(BOOTSTRAP_TENANT_ID)).costCents;
  const removed = await store.eraseTenantData(BOOTSTRAP_TENANT_ID);
  assert.equal(removed.calls, 2, "beide Owner-Calls geloescht");
  assert.equal(removed.actionItems, 1, "das Action Item des Owners zaehlt die Datenbank");
  assert.equal(removed.notifications, 1, "die Meldung des Owners zaehlt die Datenbank");
  assert.deepEqual((await db.query("SELECT id FROM notification ORDER BY id")).rows, [{ id: "nt_other" }], "die Meldung des fremden Kunden bleibt");
  assert.equal(await store.leseCallUngebunden("call_owner1"), null, "Owner-Call weg (Lesepfad)");
  assert.ok(await store.leseCallUngebunden("call_other"), "fremder Call bleibt persistiert");
  assert.equal(
    (await store.usageOf(BOOTSTRAP_TENANT_ID)).costCents,
    verbrauchVorher,
    "Verbrauch unveraendert",
  );
});

async function speicherMitBestand() {
  const { store, db } = await makePgTestStore();
  const bestand = freshState();
  bestand.tenants = [...(bestand.tenants ?? []), { id: OTHER, status: "active" }];
  bestand.notifications = bestand.notifications.filter((n) => n.callId);
  delete bestand.usage[BOOTSTRAP_TENANT_ID].costMicroCentsRem;
  await saeeBestand(db, bestand);
  await store.init();
  return store;
}

test("Loeschen nennt alle Zaehler aus der Datenbank, ein zweiter Lauf loescht nichts mehr und zaehlt ueberall 0", async () => {
  const store = await speicherMitBestand();
  assert.deepEqual(await store.eraseTenantData(BOOTSTRAP_TENANT_ID), {
    calls: 2,
    transcriptSegments: 2,
    actionItems: 1,
    notifications: 1,
    privateNumber: 0,
  });
  assert.deepEqual(await store.eraseTenantData(BOOTSTRAP_TENANT_ID), {
    calls: 0,
    transcriptSegments: 0,
    actionItems: 0,
    notifications: 0,
    privateNumber: 0,
  });
  assert.ok(await store.leseCallUngebunden("call_other"), "der fremde Anruf bleibt");
});

test("Der Export des Kunden liefert nur seine Anrufe und loescht nichts", async () => {
  const store = await speicherMitBestand();
  const data = await store.exportTenantDataGelesen(BOOTSTRAP_TENANT_ID);
  assert.equal(data.tenantId, BOOTSTRAP_TENANT_ID);
  assert.equal(typeof data.exportedAt, "string");
  assert.deepEqual(data.calls.map((c) => c.id).sort(), ["call_owner1", "call_owner2"]);
  assert.ok(await store.leseCallUngebunden("call_owner1"), "der Export entfernt keinen Anruf");
  assert.ok(await store.leseCallUngebunden("call_other"), "der fremde Anruf bleibt");
});
