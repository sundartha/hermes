import assert from "node:assert/strict";
import { test } from "node:test";

import { makeAccounts } from "../../src/kundenkonto/eingang.ts";
import { schemaErneutAnwenden } from "../pg-helpers.js";
import { neueTestdatenbank } from "../testdatenbank.js";

async function leereDatenbank() {
  const db = await neueTestdatenbank();
  await schemaErneutAnwenden(db);
  return db;
}

test("gehoert das Konto eines Kaeufers schon zu einem anderen Kunden, wird der Kauf abgelehnt und hinterlaesst weder einen neuen Kunden noch eine geaenderte Adresse", async () => {
  const db = await leereDatenbank();
  await db.query("INSERT INTO tenant (id, status) VALUES ('t_bestand', 'active')");
  await db.query("INSERT INTO account (sub, tenant_id, email, role) VALUES ('kaeufer', 't_bestand', 'alt@kunde.example', 'member')");
  const konten = makeAccounts({ withClient: (arbeit) => arbeit(db) });

  const konto = await konten.kontoAusKauf({ sub: "kaeufer", email: "neu@kunde.example", stripeKunde: "cus_kaeufer", sprache: "de" });

  assert.equal(konto, null);
  assert.deepEqual((await db.query("SELECT id, stripe_customer_id FROM tenant")).rows, [{ id: "t_bestand", stripe_customer_id: null }]);
  assert.deepEqual((await db.query("SELECT sub, tenant_id, email FROM account")).rows, [
    { sub: "kaeufer", tenant_id: "t_bestand", email: "alt@kunde.example" },
  ]);
});

test("ist das Konto des Kaeufers geschlossen, wird der Kauf abgelehnt, und das geschlossene Konto bekommt keine Stripe-Kundennummer", async () => {
  const db = await leereDatenbank();
  await db.query("INSERT INTO tenant (id, status) VALUES ('t_kaeufer', 'closed')");
  await db.query("INSERT INTO account (sub, tenant_id, email, role) VALUES ('kaeufer', 't_kaeufer', 'kaeufer@kunde.example', 'member')");
  const konten = makeAccounts({ withClient: (arbeit) => arbeit(db) });

  const konto = await konten.kontoAusKauf({ sub: "kaeufer", email: "kaeufer@kunde.example", stripeKunde: "cus_kaeufer", sprache: "de" });

  assert.equal(konto, null);
  assert.deepEqual((await db.query("SELECT id, status, stripe_customer_id FROM tenant")).rows, [
    { id: "t_kaeufer", status: "closed", stripe_customer_id: null },
  ]);
});
