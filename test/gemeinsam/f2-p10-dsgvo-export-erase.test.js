import { test } from "node:test";
import assert from "node:assert/strict";
import { makeReadRoutes } from "../../src/anrufe/routen/api-read.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { startRouterApp } from "../operator-route-app.js";
import { eigeneNummerVerbinden } from "../helpers/eigene-nummer-verbinden.js";
import { neueTestdatenbank } from "../testdatenbank.js";
import { makePgStore, BOOTSTRAP_TENANT_ID, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { stoereDatenbank } from "./datenbank-stoerung.js";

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

async function exportAbrufen(store, tenantId) {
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
    return { status: antwort.status, text: await antwort.text() };
  } finally {
    await close();
  }
}

async function exportierteNummer(store, tenantId) {
  const { status, text } = await exportAbrufen(store, tenantId);
  assert.equal(status, 200);
  return JSON.parse(text).privateNumber;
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

test("Erase ist tenant-scoped: fremde privateNumber bleibt unberuehrt", async () => {
  const { db, store } = await frischerSpeicher();
  await db.query("INSERT INTO tenant (id, status, country) VALUES ('other', 'active', 'DE')");
  await eigeneNummerVerbinden(store, BOOTSTRAP_TENANT_ID, NUM);
  await eigeneNummerVerbinden(store, "other", "+491729998877");

  await store.eraseTenantData(BOOTSTRAP_TENANT_ID);

  assert.equal(await exportierteNummer(store, BOOTSTRAP_TENANT_ID), null, "Owner-Nummer weg");
  assert.equal(await exportierteNummer(store, "other"), "+491729998877", "fremde Nummer bleibt");
});

test("Sind die Daten des Kunden gerade nicht lesbar, bekommt er einen Fehler statt eines Datenauszugs ohne seine Nummer", async (t) => {
  t.mock.method(console, "error", () => {});
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const store = await reopen(db);
  await eigeneNummerVerbinden(store, BOOTSTRAP_TENANT_ID, NUM);

  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), { tabelle: "settings", bei: "lesen" });
  const { status, text } = await exportAbrufen(store, BOOTSTRAP_TENANT_ID);
  await stoerung.beheben();

  assert.equal(status, 500, `erwartet 500 ohne Datenauszug, erhalten ${status}: ${text}`);
  assert.doesNotMatch(text, /privateNumber/);
});
