import assert from "node:assert/strict";
import { before, test } from "node:test";

import pgTreiber from "pg";

import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { pgStartUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";

const HTTP_OK = 200;
const HTTP_FOUND = 302;
const HTTP_CONFLICT = 409;
const HTTP_ERROR = 500;
const HTTP_BAD_GATEWAY = 502;
const SUB = "sub-abo-decke";
const MANDANT = "t_sub-abo-decke";
const MAIL = "kunde@abo-decke.invalid";
const ADMIN_SUB = "admin-abo-decke";
const ADMIN_MANDANT = "t_admin-abo-decke";
const ADMIN_MAIL = "betreiber@abo-decke.invalid";
const KUNDE = "cus_abo_decke";
const KARTE = "pm_abo_decke";
const ABO = "sub_abo_decke";
const PERIODE_ANFANG = 1790000000;
const PERIODE_ENDE = 1893456000;
const SITZUNG_S = 3600;
const ALT = 111;
const STARTER = 300;
const BUCHUNG_BETREFF = "Bestätigung deiner Buchung und deiner Zustimmung zum Leistungsbeginn";
const KUENDIGUNG_BETREFF = "Confirmation of your cancellation";
const NICHT_ERREICHBAR = { error: "billing_unavailable" };
const INTERNER_FEHLER = { error: "internal_error" };
const KONFIG = {
  paymentEnabled: true,
  publicUrl: "https://abo-decke.invalid",
  stripeStarterPriceId: "price_starter",
  stripeBusinessPriceId: "price_business",
};
const MANDANT_SQL = `INSERT INTO tenant
  (id, status, owner_name, first_name, kyc_level, idp_subject, stripe_customer_id, stripe_payment_method_id,
   stripe_subscription_id, stripe_plan_slug, stripe_current_period_end, stripe_cancel_at_period_end,
   widerruf_beginn_at, widerruf_beginn_version)
  VALUES ($1, 'active', 'Mandant Test', 'Mandant', 'card', $2, $3, $4, $5, $6, $7, $8,
   '2026-09-01T08:00:00.000Z', 'widerruf-beginn-v1')`;
const DECKE_SQL =
  "INSERT INTO tenant_budget (tenant_id, budget_cents, hard_cap_cents) VALUES ($1, $2, $2)";
const DECKEN_LESEN_SQL =
  "SELECT hard_cap_cents::int AS decke FROM tenant_budget WHERE tenant_id = $1";
const STATUS_SQL = "SELECT status FROM tenant WHERE id = $1";

let pg;
let poolAufPglite;
let selbstbedienung;
let routenApp;
let konfigHelfer;
let stripeAboFuer;

before(async () => {
  [pg, { poolAufPglite }, selbstbedienung, routenApp, konfigHelfer, { stripeAboFuer }] = await importNachUmgebung(
    pgStartUmgebung("postgres://attrappe.invalid/hermes", { VOICE_TARIFF_DEFAULT_CENTS: "6" }),
    () => import("../pg-helpers.js"),
    () => import("./server-mit-testdatenbank.js"),
    () => import("../gemeinsam/self-service-app.js"),
    async () => ({
      ...(await import("../operator-route-app.js")),
      ...(await import("../../src/web-auth.js")),
    }),
    () => import("../config-namespaces-helper.js"),
    () => import("../helpers/abo-ueber-abgleich.js"),
  );
});

async function alsMandant(db, sql, werte) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [MANDANT]);
  return (await db.query(sql, werte)).rows;
}

const OHNE_ABO = { abo: null, tarif: null, gekuendigt: null, karte: KARTE };
const MIT_ABO = { abo: ABO, tarif: "starter", gekuendigt: false, karte: KARTE };
const GEKUENDIGT = { ...MIT_ABO, gekuendigt: true };

async function datenbank(t, { abo, tarif, gekuendigt, karte }) {
  t.mock.method(console, "error", () => {});
  const db = await pg.pgliteAlsRolleOhneSuperuser();
  const grund = pg.makePgStoreMitSperre({
    withClient: (arbeit) => arbeit({ query: db.query, exec: db.exec }),
  });
  await grund.init();
  await alsMandant(db, MANDANT_SQL, [
    MANDANT,
    SUB,
    KUNDE,
    karte,
    abo,
    tarif,
    abo ? PERIODE_ENDE : null,
    gekuendigt,
  ]);
  await alsMandant(db, DECKE_SQL, [MANDANT, ALT]);
  return db;
}

const decken = async (db) =>
  (await alsMandant(db, DECKEN_LESEN_SQL, [MANDANT])).map((zeile) => zeile.decke);
const status = async (db) => (await alsMandant(db, STATUS_SQL, [MANDANT]))[0].status;

function stoerbar(db, stoerung) {
  const durchlassen = (sql) => {
    if (stoerung.beendet) throw new Error("Instanz beendet");
    if (stoerung.decke && sql.includes("INSERT INTO tenant_budget"))
      throw new Error("Datenbank weg");
  };
  return {
    query: async (sql, werte) => {
      durchlassen(sql);
      return db.query(sql, werte);
    },
    exec: async (sql) => {
      durchlassen(sql);
      return db.exec(sql);
    },
  };
}

function laeuferAuf(pool) {
  return {
    async withClient(arbeit) {
      const client = await pool.connect();
      try {
        return await arbeit(client);
      } finally {
        client.release();
      }
    },
  };
}

const SPEICHER_MODULE = [
  () => import("../../src/store.js?abo-decke-1"),
  () => import("../../src/store.js?abo-decke-2"),
  () => import("../../src/store.js?abo-decke-3"),
  () => import("../../src/store.js?abo-decke-4"),
  () => import("../../src/store.js?abo-decke-5"),
  () => import("../../src/store.js?abo-decke-6"),
  () => import("../../src/store.js?abo-decke-7"),
  () => import("../../src/store.js?abo-decke-8"),
  () => import("../../src/store.js?abo-decke-9"),
  () => import("../../src/store.js?abo-decke-10"),
  () => import("../../src/store.js?abo-decke-11"),
  () => import("../../src/store.js?abo-decke-12"),
  () => import("../../src/store.js?abo-decke-13"),
  () => import("../../src/store.js?abo-decke-14"),
  () => import("../../src/store.js?abo-decke-15"),
  () => import("../../src/store.js?abo-decke-16"),
  () => import("../../src/store.js?abo-decke-17"),
  () => import("../../src/store.js?abo-decke-18"),
  () => import("../../src/store.js?abo-decke-19"),
  () => import("../../src/store.js?abo-decke-20"),
  () => import("../../src/store.js?abo-decke-21"),
];
let gestartet = 0;

async function speicherStarten() {
  const modul = SPEICHER_MODULE[gestartet];
  gestartet += 1;
  return oeffneSpeicherAn(await modul());
}

function anbieter() {
  return {
    createSubscription: async () => ({
      subscriptionId: ABO,
      currentPeriodStart: PERIODE_ANFANG,
      currentPeriodEnd: PERIODE_ENDE,
    }),
    getSubscriptionCheckoutResult: async () => ({
      customerId: KUNDE,
      paymentMethodId: KARTE,
      subscriptionId: ABO,
      planSlug: "starter",
      currentPeriodStart: PERIODE_ANFANG,
      currentPeriodEnd: PERIODE_ENDE,
    }),
    getCheckoutSessionResult: async () => ({ customerId: KUNDE, paymentMethodId: KARTE }),
    listCustomerSubscriptions: async () => [
      stripeAboFuer({
        config: { billing: KONFIG },
        planSlug: "starter",
        aboKennung: ABO,
        kunde: KUNDE,
        zahlungsart: { id: KARTE, object: "payment_method", type: "card" },
      }),
    ],
    retrievePaymentMethodType: async () => "card",
    scheduleCancellation: async () => ({ cancelAtPeriodEnd: true, currentPeriodEnd: PERIODE_ENDE }),
    unscheduleCancellation: async () => ({
      cancelAtPeriodEnd: false,
      currentPeriodEnd: PERIODE_ENDE,
    }),
  };
}

async function instanz(t, db, { ohneDeckenSchreiben = false } = {}) {
  const stoerung = { decke: false, beendet: false };
  poolAufPglite(stoerbar(db, stoerung));
  const runner = laeuferAuf(new pgTreiber.Pool());
  const speicher = await speicherStarten();
  const store = ohneDeckenSchreiben ? { ...speicher, tarifDeckeSchreiben: undefined } : speicher;
  const nachweise = [];
  const auditStore = { record: async (eintrag) => void nachweise.push(eintrag.action) };
  const meldungen = [];
  const mails = [];

  async function kunde() {
    const app = await selbstbedienung.starteSelfServiceApp({
      store,
      runner,
      secret: WEB_SITZUNGS_GEHEIMNIS,
      sub: SUB,
      tenantId: MANDANT,
      email: MAIL,
      audit: (aktion) => meldungen.push(aktion),
      config: konfigHelfer.withConfigNamespaces(KONFIG),
      billing: anbieter(),
      provision: async () => ({ ok: true, wert: { reason: "already_provisioned" } }),
      auditStore,
      mailer: { sendMail: async (mail) => void mails.push(mail.subject) },
    });
    t.after(app.close);
    const senden = (methode, pfad, body) =>
      request(methode, `${app.base}/api/self-service/billing/${pfad}`, {
        cookie: app.cookie,
        body,
      });
    return {
      buchen: () => senden("POST", "subscribe", { plan: "starter" }),
      rueckkehr: (zusatz = "&plan=starter") =>
        senden("GET", `return?session_id=cs_abo_decke${zusatz}`),
      kuendigen: () => senden("POST", "cancel"),
      fortsetzen: () => senden("POST", "resume"),
    };
  }

  async function sperren() {
    const accounts = routenApp.makeAccounts(runner);
    const sessions = routenApp.makeSessions(runner);
    await accounts.upsertOnFirstLogin({ sub: ADMIN_SUB, email: ADMIN_MAIL });
    await accounts.setStatus(ADMIN_MANDANT, "active");
    const { id } = await sessions.create({
      sub: ADMIN_SUB,
      tenantId: ADMIN_MANDANT,
      ttlSeconds: SITZUNG_S,
    });
    const app = await routenApp.startRouterApp(
      routenApp.makeAdminRoutes({
        accounts,
        sessions,
        audit: auditStore,
        webAuthMw: routenApp.webAuth({ secret: WEB_SITZUNGS_GEHEIMNIS, sessions, accounts }),
        adminMw: routenApp.adminOnly({ adminEmails: [ADMIN_MAIL] }),
        store,
      }),
    );
    t.after(app.close);
    const sitzung = encodeURIComponent(routenApp.signValue(id, WEB_SITZUNGS_GEHEIMNIS));
    return request("POST", `${app.base}/api/admin/tenants/${MANDANT}/suspend`, {
      cookie: `${routenApp.SESSION_COOKIE_NAME}=${sitzung}`,
    });
  }

  return {
    kunde,
    sperren,
    stoerung,
    meldungen,
    nachweise,
    mails,
    hartBeenden: () => {
      stoerung.beendet = true;
    },
  };
}

async function aufbau(t, mandant, optionen) {
  const db = await datenbank(t, mandant);
  return { db, hermes: await instanz(t, db, optionen) };
}

async function gestoert(t, mandant) {
  const lauf = await aufbau(t, mandant);
  lauf.hermes.stoerung.decke = true;
  return lauf;
}

const inhalt = (antwort) => ({ status: antwort.status, inhalt: JSON.parse(antwort.body) });
const ziel = (antwort) => ({ status: antwort.status, ziel: antwort.location });
const weiter = (pfad) => ({ status: HTTP_FOUND, ziel: pfad });
const GEBUCHT = { status: HTTP_OK, inhalt: { plan: "starter", currentPeriodEnd: PERIODE_ENDE } };
const zumKuendigungsstand = (cancelAtPeriodEnd) => ({
  status: HTTP_OK,
  inhalt: { cancelAtPeriodEnd, currentPeriodEnd: PERIODE_ENDE },
});

test("Buchen: scheitert das Schreiben der Decke, antwortet die Route 502 und der Audit-Eintrag steht", async (t) => {
  const { db, hermes } = await gestoert(t, OHNE_ABO);
  const kunde = await hermes.kunde();

  const antwort = await kunde.buchen();

  assert.deepEqual(inhalt(antwort), { status: HTTP_BAD_GATEWAY, inhalt: NICHT_ERREICHBAR });
  assert.ok(hermes.meldungen.includes("self_service_subscribe"));
  assert.deepEqual(await decken(db), [ALT]);
});

test("Buchen: im Gutfall steht die Decke aus dem Tarif in der Datenbank", async (t) => {
  const { db, hermes } = await aufbau(t, OHNE_ABO);
  const kunde = await hermes.kunde();

  assert.deepEqual(inhalt(await kunde.buchen()), GEBUCHT);
  assert.deepEqual(await decken(db), [STARTER]);
});

test("Buchen: ein bestehendes Abo antwortet 409 und schreibt die Decke nicht", async (t) => {
  const { db, hermes } = await aufbau(t, MIT_ABO);
  const kunde = await hermes.kunde();

  assert.deepEqual(inhalt(await kunde.buchen()), {
    status: HTTP_CONFLICT,
    inhalt: { error: "already_subscribed" },
  });
  assert.deepEqual(await decken(db), [ALT]);
});

test("Rückkehr: scheitert das Schreiben der Decke, führt sie auf den Fehlerweg, Bestätigung und Audit sind erfolgt", async (t) => {
  const { db, hermes } = await gestoert(t, OHNE_ABO);
  const kunde = await hermes.kunde();

  const antwort = await kunde.rueckkehr();

  assert.deepEqual(ziel(antwort), weiter("/app?card=error"));
  assert.deepEqual(hermes.mails, [BUCHUNG_BETREFF]);
  assert.ok(hermes.meldungen.includes("self_service_subscribe"));
  assert.deepEqual(await decken(db), [ALT]);
});

test("Rückkehr: im Gutfall steht die Decke aus dem Tarif in der Datenbank", async (t) => {
  const { db, hermes } = await aufbau(t, OHNE_ABO);
  const kunde = await hermes.kunde();

  assert.deepEqual(ziel(await kunde.rueckkehr()), weiter("/app?sub=ok"));
  assert.deepEqual(await decken(db), [STARTER]);
});

test("Rückkehr: wird die Karte zum bestehenden Abo nachgebunden, führt ein gescheitertes Schreiben auf den Fehlerweg", async (t) => {
  const { hermes } = await gestoert(t, { ...MIT_ABO, karte: null });
  const kunde = await hermes.kunde();

  assert.deepEqual(ziel(await kunde.rueckkehr()), weiter("/app?card=error"));
});

test("Rückkehr: ein schon aktiviertes Abo bleibt auf dem Erfolgsweg, der Abgleich schreibt die Decke aus dem Tarif von Stripe", async (t) => {
  const { db, hermes } = await aufbau(t, MIT_ABO);
  const kunde = await hermes.kunde();

  assert.deepEqual(ziel(await kunde.rueckkehr()), weiter("/app?sub=ok"));
  assert.deepEqual(await decken(db), [STARTER], "die Rueckkehr gleicht ab und schreibt die Decke aus dem Tarif");
});

test("Rückkehr ohne Tarif: die Karte wird gespeichert und die Decke nicht geschrieben", async (t) => {
  const { db, hermes } = await aufbau(t, MIT_ABO);
  const kunde = await hermes.kunde();

  assert.deepEqual(ziel(await kunde.rueckkehr("")), weiter("/app?card=ok"));
  assert.deepEqual(await decken(db), [ALT]);
});

test("Kündigen: scheitert das Schreiben der Decke, antwortet die Route 502, Nachweis und Bestätigung sind erfolgt", async (t) => {
  const { db, hermes } = await gestoert(t, MIT_ABO);
  const kunde = await hermes.kunde();

  const antwort = await kunde.kuendigen();

  assert.deepEqual(inhalt(antwort), { status: HTTP_BAD_GATEWAY, inhalt: NICHT_ERREICHBAR });
  assert.ok(hermes.nachweise.includes("self_service_cancel_scheduled"));
  assert.deepEqual(hermes.mails, [KUENDIGUNG_BETREFF], "ohne Sprachangabe geht die Bestätigung englisch raus");
  assert.ok(hermes.meldungen.includes("self_service_cancel"));
  assert.deepEqual(await decken(db), [ALT]);
});

test("Kündigen: im Gutfall steht die Decke aus dem Tarif in der Datenbank", async (t) => {
  const { db, hermes } = await aufbau(t, MIT_ABO);
  const kunde = await hermes.kunde();

  assert.deepEqual(inhalt(await kunde.kuendigen()), zumKuendigungsstand(true));
  assert.deepEqual(await decken(db), [STARTER]);
});

test("Kündigen: eine schon vorgemerkte Kündigung antwortet 200 und schreibt die Decke nicht", async (t) => {
  const { db, hermes } = await aufbau(t, GEKUENDIGT);
  const kunde = await hermes.kunde();

  assert.deepEqual(inhalt(await kunde.kuendigen()), zumKuendigungsstand(true));
  assert.deepEqual(await decken(db), [ALT]);
});

test("Fortsetzen: scheitert das Schreiben der Decke, antwortet die Route 502 und der Nachweis steht", async (t) => {
  const { db, hermes } = await gestoert(t, GEKUENDIGT);
  const kunde = await hermes.kunde();

  const antwort = await kunde.fortsetzen();

  assert.deepEqual(inhalt(antwort), { status: HTTP_BAD_GATEWAY, inhalt: NICHT_ERREICHBAR });
  assert.ok(hermes.nachweise.includes("self_service_cancel_resumed"));
  assert.ok(hermes.meldungen.includes("self_service_resume"));
  assert.deepEqual(await decken(db), [ALT]);
});

test("Fortsetzen: im Gutfall steht die Decke aus dem Tarif in der Datenbank", async (t) => {
  const { db, hermes } = await aufbau(t, GEKUENDIGT);
  const kunde = await hermes.kunde();

  assert.deepEqual(inhalt(await kunde.fortsetzen()), zumKuendigungsstand(false));
  assert.deepEqual(await decken(db), [STARTER]);
});

test("Fortsetzen: ein nicht gekündigtes Abo antwortet 200 und schreibt die Decke nicht", async (t) => {
  const { db, hermes } = await aufbau(t, MIT_ABO);
  const kunde = await hermes.kunde();

  assert.deepEqual(inhalt(await kunde.fortsetzen()), zumKuendigungsstand(false));
  assert.deepEqual(await decken(db), [ALT]);
});

test("Sperren: gescheitertes Schreiben antwortet 500, der wiederholte Aufruf nach dem Neustart schreibt die Decke", async (t) => {
  const { db, hermes } = await gestoert(t, MIT_ABO);

  const erste = await hermes.sperren();

  assert.deepEqual(inhalt(erste), { status: HTTP_ERROR, inhalt: INTERNER_FEHLER });
  assert.equal(await status(db), "suspended");
  assert.ok(hermes.nachweise.includes("tenant_suspend"));
  assert.deepEqual(await decken(db), [ALT]);

  hermes.hartBeenden();
  const neu = await instanz(t, db);
  const zweite = await neu.sperren();

  assert.deepEqual(inhalt(zweite), {
    status: HTTP_OK,
    inhalt: { tenantId: MANDANT, status: "suspended" },
  });
  assert.deepEqual(await decken(db), [STARTER]);
});

const OHNE_SCHREIBER = { ohneDeckenSchreiben: true };

test("Speicher ohne Decken-Schreiber: Buchen antwortet wie im Gutfall", async (t) => {
  const { hermes } = await aufbau(t, OHNE_ABO, OHNE_SCHREIBER);
  const kunde = await hermes.kunde();

  assert.deepEqual(inhalt(await kunde.buchen()), GEBUCHT);
});

test("Speicher ohne Decken-Schreiber: die Rückkehr führt auf den Erfolgsweg", async (t) => {
  const { hermes } = await aufbau(t, OHNE_ABO, OHNE_SCHREIBER);
  const kunde = await hermes.kunde();

  assert.deepEqual(ziel(await kunde.rueckkehr()), weiter("/app?sub=ok"));
});

test("Speicher ohne Decken-Schreiber: Kündigen antwortet wie im Gutfall", async (t) => {
  const { hermes } = await aufbau(t, MIT_ABO, OHNE_SCHREIBER);
  const kunde = await hermes.kunde();

  assert.deepEqual(inhalt(await kunde.kuendigen()), zumKuendigungsstand(true));
});

test("Speicher ohne Decken-Schreiber: Fortsetzen antwortet wie im Gutfall", async (t) => {
  const { hermes } = await aufbau(t, GEKUENDIGT, OHNE_SCHREIBER);
  const kunde = await hermes.kunde();

  assert.deepEqual(inhalt(await kunde.fortsetzen()), zumKuendigungsstand(false));
});

test("Speicher ohne Decken-Schreiber: Sperren antwortet wie im Gutfall", async (t) => {
  const { hermes } = await aufbau(t, MIT_ABO, OHNE_SCHREIBER);

  const antwort = await hermes.sperren();

  assert.deepEqual(inhalt(antwort), {
    status: HTTP_OK,
    inhalt: { tenantId: MANDANT, status: "suspended" },
  });
});
