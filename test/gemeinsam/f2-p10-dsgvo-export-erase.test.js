import { test } from "node:test";
import assert from "node:assert/strict";
import { makeReadRoutes } from "../../src/anrufe/routen/api-read.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { startRouterApp } from "../operator-route-app.js";
import { eigeneNummerVerbinden } from "../helpers/eigene-nummer-verbinden.js";
import { neueTestdatenbank } from "../testdatenbank.js";
import { makePgStore, BOOTSTRAP_TENANT_ID } from "../../src/store/pg.js";
import { abrufMitFrist } from "./antwortfrist.mjs";

const NUM = "+491701234567";

async function reopen(db) {
  const runner = {
    withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();
  return store;
}

async function frischerSpeicher() {
  const db = await neueTestdatenbank();
  return { db, store: await reopen(db) };
}

async function exportierteNummer(store, tenantId) {
  const { base, close } = await startRouterApp(
    makeReadRoutes({
      store,
      config: withConfigNamespaces({}),
      audit: () => {},
      tenant: { requestTenant: () => tenantId, requireTenant: () => tenantId, tenantOwnsCall: () => true },
    }),
  );
  try {
    const antwort = await abrufMitFrist(`${base}/api/tenant-data/export`);
    assert.equal(antwort.status, 200);
    return (await antwort.json()).privateNumber;
  } finally {
    await close();
  }
}

test("Export enthaelt privateNumber; Erase entfernt sie (Art. 15 <-> Art. 17)", async () => {
  const { db, store } = await frischerSpeicher();
  await eigeneNummerVerbinden(store, BOOTSTRAP_TENANT_ID, NUM);

  assert.equal(await exportierteNummer(store, BOOTSTRAP_TENANT_ID), NUM, "Export enthaelt die Nummer");

  const removed = await store.eraseTenantData(BOOTSTRAP_TENANT_ID);

  assert.equal(removed.privateNumber, 1, "Loesch-Zaehler meldet die entfernte Nummer (0/1)");
  assert.equal(await exportierteNummer(store, BOOTSTRAP_TENANT_ID), null, "Export nach Erase: keine Nummer");
  const { rows } = await db.query("SELECT private_number FROM tenant WHERE id = $1", [BOOTSTRAP_TENANT_ID]);
  assert.equal(rows[0].private_number, null, "die Kundenzeile traegt keine Nummer mehr");
});

test("ohne gesetzte privateNumber: Export null, Erase-Zaehler 0 (kein Phantom-Loeschen)", async () => {
  const { store } = await frischerSpeicher();
  assert.equal(await exportierteNummer(store, BOOTSTRAP_TENANT_ID), null, "keine Nummer -> Export null");
  assert.equal((await store.eraseTenantData(BOOTSTRAP_TENANT_ID)).privateNumber, 0, "nichts zu loeschen -> Zaehler 0");
});

test("AK4: Loesch-Zaehler ist PII-frei (Zahl, nicht der Nummern-Wert)", async () => {
  const { store } = await frischerSpeicher();
  await eigeneNummerVerbinden(store, BOOTSTRAP_TENANT_ID, NUM);
  const removed = await store.eraseTenantData(BOOTSTRAP_TENANT_ID);
  assert.equal(typeof removed.privateNumber, "number", "Zaehler ist eine Zahl");
  assert.notEqual(removed.privateNumber, NUM, "Zaehler ist NICHT der Nummern-Wert");
  assert.equal(
    JSON.stringify(removed).includes(NUM),
    false,
    "der Nummern-Wert taucht nirgends im Zaehler auf",
  );
});

test("Erase persistiert ueber Restart, auch ohne Calls", async () => {
  const db = await neueTestdatenbank();
  const store = await reopen(db);
  await eigeneNummerVerbinden(store, BOOTSTRAP_TENANT_ID, NUM);

  assert.equal(
    await (await reopen(db)).tenantPrivateNumber(BOOTSTRAP_TENANT_ID),
    NUM,
    "Nummer vor Erase persistiert",
  );

  const removed = await store.eraseTenantData(BOOTSTRAP_TENANT_ID);
  assert.equal(removed.calls, 0, "Vorbedingung: der Kunde hat keine Anrufe");
  assert.equal(removed.privateNumber, 1, "privateNumber entfernt");

  const reopened = await reopen(db);
  assert.equal(
    await reopened.tenantPrivateNumber(BOOTSTRAP_TENANT_ID),
    null,
    "Nummer nach Erase weg (ueberlebt den Restart)",
  );
  assert.equal(await exportierteNummer(reopened, BOOTSTRAP_TENANT_ID), null, "Export nach Restart: keine Nummer");
});

test("Erase ist tenant-scoped: fremde privateNumber bleibt unberuehrt", async () => {
  const { db, store } = await frischerSpeicher();
  await db.query("INSERT INTO tenant (id, status, country) VALUES ('other', 'active', 'DE')");
  await eigeneNummerVerbinden(store, BOOTSTRAP_TENANT_ID, NUM);
  await eigeneNummerVerbinden(store, "other", "+491729998877");

  await store.eraseTenantData(BOOTSTRAP_TENANT_ID);

  assert.equal(await exportierteNummer(store, BOOTSTRAP_TENANT_ID), null, "Owner-Nummer weg");
  assert.equal(await exportierteNummer(store, "other"), "+491729998877", "fremde Nummer bleibt");
});
