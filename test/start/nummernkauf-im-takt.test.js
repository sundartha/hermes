import { test, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { BASE_ENV } from "../helpers.js";
import { aufraeumenVormerken, vorlage } from "../pglite-helfer.js";
import { poolAufPglite, serverImportieren } from "../abrechnung/server-mit-testdatenbank.js";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";

const MANDANT = "t_kauf_takt";
const MANDANT_AKTIV = "t_kauf_takt_aktiv";
const NUMMER_ID = "num_kauf_takt";
const AUFTRAG_ID = "job_kauf_takt";
const BESITZER = "ausgefallen-host:00000000-0000-4000-8000-0000000000d4";
const TELNYX_BASIS = "https://telnyx.kauf-takt.invalid";
const STRIPE_BASIS = "https://stripe.kauf-takt.invalid";
const ZAHLUNGSABSICHT_ID = "pi_kauf_takt";
const KARTE = { customerId: "cus_kauf_takt", paymentMethodId: "pm_kauf_takt", paymentMethodType: "card" };
const ERSATZ = "+12025550192";
const ZEITGRENZE_MS = 120_000;
const EINMAL = 1;

function umgebungSetzen() {
  Object.assign(process.env, BASE_ENV, {
    ...pgSpeicherUmgebung("postgres://kauf-takt-attrappe.invalid/hermes"),
    SESSION_SECRET: "kauf-takt-signierwert",
    PROVISIONING_ENABLED: "true",
    PROVISIONING_REDRIVE_MAX_AGE_MS: "3600000",
    TELNYX_API_KEY: "KEYtest-kauf-takt",
    TELNYX_API_BASE: TELNYX_BASIS,
    TELNYX_CONNECTION_ID: "kauf-takt-verbindung",
    STRIPE_API_BASE: STRIPE_BASIS,
  });
}

async function datenbankAnlegen(storeHolen) {
  const anlegen = aufraeumenVormerken(storeHolen);
  const db = await anlegen(await vorlage("leer", async () => {}, []));
  await db.exec(`CREATE ROLE kauf_takt_app NOSUPERUSER NOBYPASSRLS CREATEROLE;
    GRANT CREATE, USAGE ON SCHEMA public TO kauf_takt_app;
    SET ROLE kauf_takt_app;`);
  poolAufPglite(db);
  return db;
}

const alsJson = (koerper) => new Response(JSON.stringify(koerper), { status: 200 });

const abgefangen = new EventEmitter();

function istStripeZahlungsabsicht(ziel, methode) {
  return ziel.origin === STRIPE_BASIS && methode === "POST" && ziel.pathname.startsWith("/v1/payment_intents");
}

const telnyxLesen = () => ({
  "/v2/available_phone_numbers": { data: [{ phone_number: ERSATZ }] },
  "/v2/number_orders": { data: [] },
});

function aussenweltAbfangen() {
  const bestellungen = [];
  globalThis.fetch = async (url, optionen = {}) => {
    const ziel = new URL(String(url));
    const methode = (optionen.method ?? "GET").toUpperCase();
    const gelesen = ziel.origin === TELNYX_BASIS && methode === "GET" ? telnyxLesen()[ziel.pathname] : undefined;
    if (gelesen) return alsJson(gelesen);
    if (ziel.origin === TELNYX_BASIS && methode === "POST" && ziel.pathname === "/v2/number_orders") {
      bestellungen.push(ziel.pathname);
      abgefangen.emit("aenderung", "bestellung");
      throw new Error("Testaufbau: Bestellung nicht fortgefuehrt");
    }
    if (istStripeZahlungsabsicht(ziel, methode)) return alsJson({ id: ZAHLUNGSABSICHT_ID, status: "requires_capture" });
    throw new Error(`Testaufbau: Zugriff nach außen gesperrt (${methode} ${ziel.origin}${ziel.pathname})`);
  };
  return bestellungen;
}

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
      abgefangen.emit("aenderung", "protokoll");
      original(...teile);
    };
  }
  return zeilen;
}

let store = null;
umgebungSetzen();
const db = await datenbankAnlegen(() => store);
const bestellungen = aussenweltAbfangen();
const protokoll = protokollMitschreiben();
store = await import("../../src/store/eingang.js");
const { legeMandantAn, legeNummernAn } = await import("../pg-helpers.js");
await store.oeffneSpeicher();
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

test("Nummernkauf im Takt: der Start laesst den Auftrag der lebenden Instanz liegen, nach deren Ausfall bestellt der Takt einmal und traegt die eigene Kennung ein", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { warteBis } = await import("../pg-helpers.js");
  await warteBis(t, { quellen: [abgefangen] }, ohneHalt(() => protokoll.includes(`[provision-reconcile] fremd job=${AUFTRAG_ID}`)));
  assert.deepEqual(bestellungen, []);
  await db.query("DELETE FROM instanz_lebenszeichen WHERE kennung = $1", [BESITZER]);
  await warteBis(t, { quellen: [abgefangen] }, ohneHalt(() => bestellungen.length >= EINMAL));
  const { rows } = await db.transaction(async (transaktion) => {
    await transaktion.query("SELECT set_config('app.current_tenant', $1, true)", [MANDANT]);
    return transaktion.query("SELECT instanz FROM provisioning_job WHERE id = $1", [AUFTRAG_ID]);
  });
  const lage = await store.besitzLage();
  assert.equal(rows[0].instanz, lage.eigene);
  assert.equal(bestellungen.length, EINMAL);
});
