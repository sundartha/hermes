import assert from "node:assert/strict";
import { test } from "node:test";

import { makeAccounts } from "../../src/kundenkonto/web-auth.js";
import { runnerMitAbrissBeimZuruecknehmen } from "../helpers/abriss-beim-zuruecknehmen.js";
import { schemaErneutAnwenden } from "../pg-helpers.js";
import { neueTestdatenbank } from "../testdatenbank.js";

const ERSTE_ANMELDUNG = { sub: "neu", email: "neu@kunde.example" };
const KONTO_SCHEITERT_SQL = `CREATE FUNCTION konto_gesperrt() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION 'Konto nicht gespeichert'; END $$;
  CREATE TRIGGER konto_gesperrt BEFORE INSERT ON account FOR EACH ROW EXECUTE FUNCTION konto_gesperrt()`;

async function leereDatenbank() {
  const db = await neueTestdatenbank();
  await schemaErneutAnwenden(db);
  return db;
}

async function kontenMitGestoerterDatenbank() {
  const db = await leereDatenbank();
  await db.exec(KONTO_SCHEITERT_SQL);
  const verworfen = [];
  return { konten: makeAccounts(runnerMitAbrissBeimZuruecknehmen(db, verworfen)), verworfen };
}

test("scheitert die erste Anmeldung an der Datenbank und danach auch das Zuruecknehmen, erfaehrt der Aufrufer, warum die Anmeldung scheiterte", async () => {
  const { konten } = await kontenMitGestoerterDatenbank();

  await assert.rejects(konten.upsertOnFirstLogin(ERSTE_ANMELDUNG), { message: "Konto nicht gespeichert" });
});

test("scheitert die erste Anmeldung an der Datenbank und danach auch das Zuruecknehmen, wird die Verbindung genau einmal verworfen, statt mit offener Transaktion an den naechsten Kunden zu gehen", async () => {
  const { konten, verworfen } = await kontenMitGestoerterDatenbank();

  await assert.rejects(konten.upsertOnFirstLogin(ERSTE_ANMELDUNG));

  assert.deepEqual(verworfen, ["Verbindung beim Zuruecknehmen abgerissen"]);
});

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
