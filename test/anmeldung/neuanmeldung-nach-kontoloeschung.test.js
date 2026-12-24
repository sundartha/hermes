import { test, before } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";
import anfrageMitFrist from "../gemeinsam/anfrage-mit-frist.mjs";
import { STRIPE_ABGLEICH_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS, TELNYX_RESERVIERUNG_SCHLUESSEL, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { PREIS_JE_TARIF, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";

const KONTO_LOESCHEN = "konto-loeschen";
const WORKOS_BASIS = "https://api.workos.test";
const WORKOS_VERWALTUNG = "wm-neuanmeldung";
const TELNYX_BASIS = "https://api.telnyx.test";
const NUTZER_PFAD = "/user_management/users/";
const LOKAL = "http://127.0.0.1:";
const HTTP_OK = 200;
const HTTP_FOUND = 302;
const HTTP_NICHT_DA = 404;
const BETREIBER = "owner";

const START = "2025-06-01T00:00:00.000Z";
const GESPERRT_SEIT = "2025-12-24T10:00:00.000Z";
const STICHTAG = "2026-12-24T10:00:00.000Z";

const MAIL = "wiederkehr@neuanmeldung.invalid";
const ALTE_ANMELDUNG = "user_alt_vor_loeschung";
const NEUE_ANMELDUNG = "user_neu_nach_loeschung";
const ALT = "t_alt_geloescht";
const ALT_KUNDE = "cus_alt_geloescht";
const ALT_NUMMER = "+4930555000991";

let config, wireWebLogin, installGlobalMiddleware, webAuth, makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser, withStripeStub, steuereTestUhr, jetztMs;

before(async () => {
  [{ config }, { wireWebLogin }, { installGlobalMiddleware }, webAuth, { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser }, { steuereTestUhr, jetztMs }] = await importNachUmgebung(
    { VOICE_TARIFF_DEFAULT_CENTS: "6" },
    () => import("../../src/config.ts"),
    () => import("../../src/wiring/web-login.js"),
    () => import("../../src/app.js"),
    () => import("../../src/kundenkonto/web-auth.js"),
    () => import("../pg-helpers.js"),
    () => import("../../src/utils/zeitquelle.ts"),
  );
  const { makeStripeStub } = await import("../helpers.js");
  Object.assign(config.billing, {
    stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
    stripeStarterPriceId: PREIS_JE_TARIF.starter,
    stripeBusinessPriceId: PREIS_JE_TARIF.business,
  });
  Object.assign(config.tenancy, { selfServiceEnabled: true, multiTenant: true });
  Object.assign(config.auth, {
    sessionSecret: WEB_SITZUNGS_GEHEIMNIS,
    workosApiBase: WORKOS_BASIS,
    workosManagementApiKey: WORKOS_VERWALTUNG,
    oidcClientId: "client_neuanmeldung",
    oidcClientSecret: "secret_neuanmeldung",
  });
  Object.assign(config.telephony, { telnyxApiKey: TELNYX_RESERVIERUNG_SCHLUESSEL, telnyxApiBase: TELNYX_BASIS });
  withStripeStub = makeStripeStub(config, STRIPE_ABGLEICH_SCHLUESSEL);
});

function stelleUhr(zeitpunkt) {
  steuereTestUhr({ art: "anhalten" });
  steuereTestUhr({ art: "vorstellen", ms: Date.parse(zeitpunkt) - jetztMs() });
}

function anbieterAttrappe() {
  const stand = { anfragen: [], nutzer: null };
  stand.meldetSichAn = (nutzer) => {
    stand.nutzer = nutzer;
  };
  stand.workosLoeschungen = () =>
    stand.anfragen.filter((a) => a.origin === WORKOS_BASIS && a.methode === "DELETE").map((a) => decodeURIComponent(a.pfad.slice(NUTZER_PFAD.length)));
  const liste = (daten) => Response.json({ object: "list", data: daten, has_more: false });
  const wege = [
    { passt: (z, m) => m === "GET" && z.pathname === "/v1/subscriptions", antwort: () => liste([stripeAbo({ id: "sub_alt_geloescht", status: "canceled" })]) },
    { passt: (z, m) => m === "GET" && (z.pathname === "/v1/checkout/sessions" || z.pathname === "/v1/events"), antwort: () => liste([]) },
    { passt: (z, m) => z.origin === WORKOS_BASIS && m === "DELETE", antwort: () => new Response(null, { status: HTTP_OK }) },
    {
      passt: (z, m) => z.origin === WORKOS_BASIS && m === "POST" && z.pathname === "/user_management/authenticate",
      antwort: () => Response.json({ user: stand.nutzer, access_token: `h.${Buffer.from(JSON.stringify({ sid: "sess_workos_neu" })).toString("base64url")}.s` }),
    },
  ];
  stand.fetch = async (url, optionen = {}) => {
    const ziel = new URL(String(url));
    const methode = (optionen.method ?? "GET").toUpperCase();
    stand.anfragen.push({ origin: ziel.origin, methode, pfad: ziel.pathname });
    const weg = wege.find((eintrag) => eintrag.passt(ziel, methode));
    return weg ? weg.antwort(ziel) : new Response("{}", { status: HTTP_NICHT_DA });
  };
  return stand;
}

async function alterMandantMitDaten(db) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [ALT]);
  await db.query(
    `INSERT INTO tenant (id, status, idp_subject, first_name, owner_name, stripe_customer_id, stripe_subscription_id, abo_zustand, suspended_at, country)
     VALUES ($1, 'suspended', $2, 'Wiebke', 'Wiebke Wiederkehr', $3, 'sub_alt_geloescht', 'beendet', $4, 'DE')`,
    [ALT, ALTE_ANMELDUNG, ALT_KUNDE, GESPERRT_SEIT],
  );
  await db.query(`INSERT INTO account (sub, email, tenant_id) VALUES ($1, $2, $3)`, [ALTE_ANMELDUNG, MAIL, ALT]);
  await db.query(`INSERT INTO number (id, tenant_id, e164, provider, status, provider_number_id) VALUES ('num_alt', $1, $2, 'telnyx', 'released', 'pnum_alt')`, [ALT, ALT_NUMMER]);
  await db.query(
    `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, from_e164, to_e164)
     VALUES ('call_alt', $1, 'tok_call_alt', 'outbound', 'completed', '2025-11-01T09:00:00.000Z', $2, '+4930555999002')`,
    [ALT, ALT_NUMMER],
  );
  await db.query(`INSERT INTO profile (tenant_id, data) VALUES ($1, $2)`, [ALT, JSON.stringify({ firstName: "Wiebke", lastName: "Wiederkehr" })]);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [BETREIBER]);
}

function anfrageSenden(basis, { pfad, kopf = {} }) {
  const ziel = new URL(`${basis}${pfad}`);
  return new Promise((fertig, scheitern) => {
    const anfrage = anfrageMitFrist({ hostname: ziel.hostname, port: ziel.port, path: `${ziel.pathname}${ziel.search}`, method: "GET", headers: kopf }, (antwort) => {
      antwort.resume();
      antwort.on("end", () => fertig({ status: antwort.statusCode, ziel: antwort.headers.location, cookies: antwort.headers["set-cookie"] ?? [] }));
    });
    anfrage.on("error", scheitern);
    anfrage.end();
  });
}

async function ueberOidcAnmelden(basis) {
  const start = await anfrageSenden(basis, { pfad: "/auth/login" });
  assert.equal(start.status, HTTP_FOUND, "/auth/login leitet zu WorkOS weiter");
  const state = new URL(start.ziel).searchParams.get("state");
  const cookie = start.cookies.map((zeile) => zeile.split(";")[0]).join("; ");
  return anfrageSenden(basis, { pfad: `/auth/callback?code=code_neu&state=${encodeURIComponent(state)}`, kopf: { cookie } });
}

async function hermesStarten(db, runner, store) {
  const app = express();
  installGlobalMiddleware({ app, config });
  const laeufe = new Map();
  const { zeitplaeneAnmelden } = await wireWebLogin({
    sendeAlarm: () => {},
    app,
    config,
    store,
    audit: () => {},
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
    messaging: () => ({ sendSms: async () => {} }),
    zeitplan: { plane: async (name, _intervallMs, { lauf }) => laeufe.set(name, lauf) },
  });
  await zeitplaeneAnmelden();
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, "127.0.0.1", () => fertig(laufend));
  });
  return {
    basis: `${LOKAL}${server.address().port}`,
    kontoLoeschLauf: async () => {
      const lauf = laeufe.get(KONTO_LOESCHEN);
      assert.equal(typeof lauf, "function", `wireWebLogin meldet den Zeitplan ${KONTO_LOESCHEN} an`);
      await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [BETREIBER]);
      await lauf();
    },
    schliessen: () => new Promise((zu) => server.close(zu)),
  };
}

async function zeilen(db, sql, werte) {
  return (await db.query(sql, werte)).rows;
}

async function spurenDesAltenMandanten(db) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [ALT]);
  const spuren = {
    tenant: await zeilen(db, `SELECT id FROM tenant WHERE id = $1`, [ALT]),
    account: await zeilen(db, `SELECT sub FROM account WHERE tenant_id = $1 OR sub = $2`, [ALT, ALTE_ANMELDUNG]),
    number: await zeilen(db, `SELECT id FROM number WHERE tenant_id = $1 OR e164 = $2`, [ALT, ALT_NUMMER]),
    call: await zeilen(db, `SELECT id FROM call WHERE tenant_id = $1`, [ALT]),
    profile: await zeilen(db, `SELECT tenant_id FROM profile WHERE tenant_id = $1`, [ALT]),
  };
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [BETREIBER]);
  return spuren;
}

const KEINE_SPUREN = { tenant: [], account: [], number: [], call: [], profile: [] };

async function datenDesNeuenMandanten(db, tenantId) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);
  const daten = {
    tenant: await zeilen(db, `SELECT status, suspended_at, abo_zustand, stripe_customer_id FROM tenant WHERE id = $1`, [tenantId]),
    call: await zeilen(db, `SELECT id FROM call WHERE tenant_id = $1`, [tenantId]),
    number: await zeilen(db, `SELECT id FROM number WHERE tenant_id = $1`, [tenantId]),
    profile: await zeilen(db, `SELECT tenant_id FROM profile WHERE tenant_id = $1`, [tenantId]),
  };
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [BETREIBER]);
  return daten;
}

test("K9: nach der Löschung meldet sich dieselbe E-Mail-Adresse mit neuer WorkOS-Kennung an und bekommt ein leeres, neues, gesperrtes Konto; der alte Mandant kommt auch durch save() nicht zurück", async () => {
  const anbieter = anbieterAttrappe();
  await withStripeStub(anbieter.fetch, async () => {
    stelleUhr(START);
    const db = await pgliteAlsRolleOhneSuperuser();
    const runner = { withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }) };
    const store = makePgStoreMitSperre(runner);
    await store.init();
    const hermes = await hermesStarten(db, runner, store);
    try {
      await alterMandantMitDaten(db);
      await store.init();
      assert.ok(
        store.load().tenants.some((mandant) => mandant.id === ALT),
        "Ausgangslage: der alte Mandant steht in der Kopie im Arbeitsspeicher dieser Instanz",
      );

      stelleUhr(STICHTAG);
      await hermes.kontoLoeschLauf();
      assert.deepEqual(anbieter.workosLoeschungen(), [ALTE_ANMELDUNG], "Ausgangslage: der Lauf hat die alte Anmeldung bei WorkOS gelöscht");
      assert.deepEqual(await spurenDesAltenMandanten(db), KEINE_SPUREN, "Ausgangslage: der alte Mandant ist gelöscht");

      anbieter.meldetSichAn({ id: NEUE_ANMELDUNG, email: MAIL, email_verified: true, first_name: "Wiebke", last_name: "Wiederkehr" });
      const rueckweg = await ueberOidcAnmelden(hermes.basis);
      assert.equal(rueckweg.status, HTTP_FOUND, "der Callback meldet die Person an");
      assert.ok(
        rueckweg.cookies.some((zeile) => zeile.startsWith(`${webAuth.SESSION_COOKIE_NAME}=`)),
        "die Anmeldung bekommt eine Sitzung",
      );

      const konten = await zeilen(db, `SELECT sub, tenant_id FROM account WHERE email = $1`, [MAIL]);
      assert.equal(konten.length, 1, "zur E-Mail-Adresse gibt es genau eine Anmeldung");
      assert.equal(konten[0].sub, NEUE_ANMELDUNG);
      const neu = konten[0].tenant_id;
      assert.notEqual(neu, ALT, "die neue Anmeldung bekommt einen neuen Mandanten, nicht die alte Kennung");
      assert.deepEqual(
        await datenDesNeuenMandanten(db, neu),
        { tenant: [{ status: "suspended", suspended_at: null, abo_zustand: null, stripe_customer_id: null }], call: [], number: [], profile: [] },
        "der neue Mandant ist gesperrt bis zum Abo, ohne Anrufe, Nummer, Profil, Sperrbeginn, Abo-Zustand und Stripe-Kunden",
      );

      await store.save();
      await store.drainFlushes();
      assert.deepEqual(await spurenDesAltenMandanten(db), KEINE_SPUREN, "ein späteres save() der löschenden Instanz schreibt den alten Mandanten, seine Nummer und Anrufe nicht zurück");
    } finally {
      await hermes.schliessen();
    }
  });
});
