import { test, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { BASE_ENV } from "../helpers.js";
import { aufraeumenVormerken, vorlage } from "../testdatenbank.js";
import { poolAufTestdatenbank, serverImportieren } from "../abrechnung/server-mit-testdatenbank.js";
import { starteNachbau } from "../gemeinsam/nachbau.js";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";

const MANDANT = "t_kauf_takt";
const MANDANT_AKTIV = "t_kauf_takt_aktiv";
const NUMMER_ID = "num_kauf_takt";
const AUFTRAG_ID = "job_kauf_takt";
const BESITZER = "ausgefallen-host:00000000-0000-4000-8000-0000000000d4";
const NUMMER_BESTELLEN = Object.freeze({ methode: "POST", pfad: "/v2/number_orders" });
const KARTE = { customerId: "cus_kauf_takt", paymentMethodId: "pm_kauf_takt", paymentMethodType: "card" };
const ZEITGRENZE_MS = 120_000;
const EINMAL = 1;

function umgebungSetzen() {
  Object.assign(process.env, BASE_ENV, {
    ...pgSpeicherUmgebung("postgres://kauf-takt-attrappe.invalid/hermes"),
    SESSION_SECRET: "kauf-takt-signierwert",
    PROVISIONING_ENABLED: "true",
    PROVISIONING_REDRIVE_MAX_AGE_MS: "3600000",
    ...nachbau.umgebungFuerHermes,
    TELNYX_CONNECTION_ID: "kauf-takt-verbindung",
  });
}

async function datenbankAnlegen(storeHolen) {
  const anlegen = aufraeumenVormerken(storeHolen);
  const db = await anlegen(await vorlage("leer", async () => {}, []));
  await db.exec(`CREATE ROLE kauf_takt_app NOSUPERUSER NOBYPASSRLS CREATEROLE;
    GRANT CREATE, USAGE ON SCHEMA public TO kauf_takt_app;
    SET ROLE kauf_takt_app;`);
  poolAufTestdatenbank(db);
  return db;
}

const aenderungen = new EventEmitter();

const nummerAnlegen = (db, nummer) => db.transaction((transaktion) => legeNummernAn(transaktion, { numbers: [nummer] }));

const mandantAnlegen = (db, tenantId, felder) =>
  db.transaction(async (transaktion) => {
    await legeMandantAn(transaktion, tenantId, felder);
    await transaktion.query("SELECT set_config('app.current_tenant', '', false)");
  });

async function mandantMitAktiverNummer(store, db) {
  await mandantAnlegen(db, MANDANT_AKTIV, { ownerName: "Kauf Takt Aktiv" });
  await store.setKycLevel(MANDANT_AKTIV, "card");
  await nummerAnlegen(db, { id: "num_kauf_takt_aktiv", tenantId: MANDANT_AKTIV, e164: "+12025550193", provider: "telnyx", status: "active", providerNumberId: "pn_aktiv", country: "US" });
}

async function mandantMitOffenemAuftrag(store, db) {
  await mandantAnlegen(db, MANDANT, { ownerName: "Kauf Takt" });
  await store.setKycLevel(MANDANT, "card");
  await store.setTenantStripe(MANDANT, KARTE);
  await nummerAnlegen(db, { id: NUMMER_ID, tenantId: MANDANT, e164: null, provider: "telnyx", status: "provisioning", country: "US", providerNumberId: null });
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [MANDANT]);
  await db.query(
    `INSERT INTO provisioning_job (id, tenant_id, number_id, kind, status, idempotency_key, attempts, created_at, instanz)
     VALUES ($1, $2, $3, 'provision_number', 'queued', $4, 0, now(), $5)`,
    [AUFTRAG_ID, MANDANT, NUMMER_ID, `provision_${NUMMER_ID}`, BESITZER],
  );
  await db.query("INSERT INTO instanz_lebenszeichen (kennung, gemeldet_um) VALUES ($1, now())", [BESITZER]);
}

const HALT_WEGEN_ZUSTAND = /\[provision-reconcile\] hold .*grund=mid_flight/;

function protokollMitschreiben() {
  const zeilen = [];
  for (const stufe of ["log", "warn", "error"]) {
    const original = console[stufe].bind(console);
    console[stufe] = (...teile) => {
      zeilen.push(teile.map(String).join(" "));
      aenderungen.emit("aenderung", "protokoll");
      original(...teile);
    };
  }
  return zeilen;
}

let store = null;
const nachbau = await starteNachbau({ after });
await nachbau.bestelle({ ...NUMMER_BESTELLEN, ausbleibt: true, anzahl: "alle" });
umgebungSetzen();
const db = await datenbankAnlegen(() => store);
const protokoll = protokollMitschreiben();
store = await import("../../src/store/eingang.js").then(oeffneSpeicherAn);
const { legeMandantAn, legeNummernAn, warteBis } = await import("../pg-helpers.js");
await mandantMitAktiverNummer(store, db);
await mandantMitOffenemAuftrag(store, db);
const server = await serverImportieren();
after(() => {
  server.closeAllConnections();
  server.close();
});

const ohneHalt = (bedingung) => () => {
  assert.equal(
    protokoll.some((zeile) => HALT_WEGEN_ZUSTAND.test(zeile)),
    false,
    "der Auftrag einer Nummer im Zustand provisioning wird nicht wegen dieses Zustands gehalten",
  );
  return bedingung();
};

async function bestellungBeimAnbieter(t) {
  const lage = { eingegangen: false };
  const eingang = nachbau.warteAufAnfragen(t, NUMMER_BESTELLEN).then(() => {
    lage.eingegangen = true;
    aenderungen.emit("aenderung", "bestellung");
  });
  await Promise.all([eingang, warteBis(t, { quellen: [aenderungen] }, ohneHalt(() => lage.eingegangen))]);
}

test("Nummernkauf im Takt: der Start laesst den Auftrag der lebenden Instanz liegen, nach deren Ausfall bestellt der Takt einmal und traegt die eigene Kennung ein", { timeout: ZEITGRENZE_MS }, async (t) => {
  await warteBis(t, { quellen: [aenderungen] }, ohneHalt(() => protokoll.includes(`[provision-reconcile] fremd job=${AUFTRAG_ID}`)));
  assert.deepEqual(await nachbau.anfragen(NUMMER_BESTELLEN), []);
  await db.query("DELETE FROM instanz_lebenszeichen WHERE kennung = $1", [BESITZER]);
  await bestellungBeimAnbieter(t);
  const { rows } = await db.transaction(async (transaktion) => {
    await transaktion.query("SELECT set_config('app.current_tenant', $1, true)", [MANDANT]);
    return transaktion.query("SELECT instanz FROM provisioning_job WHERE id = $1", [AUFTRAG_ID]);
  });
  const lage = await store.besitzLage();
  assert.equal(rows[0].instanz, lage.eigene);
  assert.equal((await nachbau.anfragen(NUMMER_BESTELLEN)).length, EINMAL);
});
