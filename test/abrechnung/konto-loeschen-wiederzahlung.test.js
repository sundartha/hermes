import { test, before } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import express from "express";
import { stripeKundenWarteschlangeFuer } from "../gemeinsam/stripe-kunden-warteschlange.js";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";
import anfrageMitFrist from "../gemeinsam/anfrage-mit-frist.mjs";
import request from "../gemeinsam/testserver-anfrage.mjs";
import { STRIPE_ABGLEICH_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS, STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH, TELNYX_RESERVIERUNG_SCHLUESSEL, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { PREIS_JE_TARIF, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";

const KONTO_LOESCHEN = "konto-loeschen";
const ABGLEICH = "abgleich";
const WEBHOOK_PFAD = "/webhooks/stripe";
const KASSE_PFAD = "/api/self-service/billing/checkout-session";
const KASSE = "cs_wiederzahlung";
const WORKOS_BASIS = "https://api.workos.test";
const WORKOS_VERWALTUNG = "wm-wiederzahlung";
const TELNYX_BASIS = "https://api.telnyx.test";
const NUTZER_PFAD = "/user_management/users/";
const LOKAL = "http://127.0.0.1:";
const HTTP_OK = 200;
const HTTP_NICHT_DA = 404;
const MS_PER_S = 1000;
const GEGENSEITE_DARF_ARBEITEN_MS = 1000;
const SITZUNG_TTL_S = 10 * 365 * 24 * 60 * 60;
const AUDIT_AKTION = "konto_geloescht_nach_frist";

const SUB = "wiederzahlung-kunde";
const TENANT = `t_${SUB}`;
const MAIL = "kunde@wiederzahlung.invalid";
const STRIPE_KUNDE = "cus_wiederzahlung";
const ERSTES_ABO = "sub_wiederzahlung_erst";
const NEUES_ABO = "sub_wiederzahlung_neu";
const NUMMER_ID = "num_wiederzahlung";
const ANBIETER_NUMMER_ID = "pnum_wiederzahlung";

const START = "2025-06-01T10:00:00.000Z";
const ERSTE_SPERRE = "2025-12-24T10:00:00.000Z";
const WIEDER_BEZAHLT = "2026-03-24T10:00:00.000Z";
const NEUES_ABO_ENDET = "2026-06-24T10:00:00.000Z";
const ZWOELF_MONATE_NACH_ERSTER_SPERRE = "2026-12-24T10:00:00.000Z";
const TAG_VOR_ABLAUF_DER_NEUEN_SPERRE = "2027-06-23T10:00:00.000Z";
const ZWOELF_MONATE_NACH_NEUER_SPERRE = "2027-06-24T10:00:00.000Z";

let config, wireWebLogin, installGlobalMiddleware, webAuth, makePgStoreMitSperre, testdatenbankAlsRolleOhneSuperuser, nummernFreigabe, runNummernAbgleich;
let withStripeStub, steuereTestUhr, jetztMs;

before(async () => {
  [{ config }, { wireWebLogin }, { installGlobalMiddleware }, webAuth, { makePgStoreMitSperre, testdatenbankAlsRolleOhneSuperuser }, { nummernFreigabe, runNummernAbgleich }, { steuereTestUhr, jetztMs }] =
    await importNachUmgebung(
      { VOICE_TARIFF_DEFAULT_CENTS: "6" },
      () => import("../../src/config.ts"),
      () => import("../../src/wiring/web-login.js"),
      () => import("../../src/app.js"),
      () => import("../../src/kundenkonto/web-auth.js"),
      () => import("../pg-helpers.js"),
      () => import("../../src/nummern/eingang.ts"),
      () => import("../../src/utils/zeitquelle.ts"),
    );
  const { makeStripeStub } = await import("../helpers.js");
  Object.assign(config.billing, {
    stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
    stripePublishableKey: STRIPE_START_TEST_SCHLUESSEL_OEFFENTLICH,
    stripeStarterPriceId: PREIS_JE_TARIF.starter,
    stripeBusinessPriceId: PREIS_JE_TARIF.business,
    stripeNumberSetupPriceId: "price_test_einrichtung",
    paymentCurrency: "eur",
    stripeCustomerRetryDelayMs: 0,
  });
  config.server.publicUrl = "https://hermes.wiederzahlung.invalid";
  Object.assign(config.tenancy, { selfServiceEnabled: true, multiTenant: true });
  Object.assign(config.auth, { sessionSecret: WEB_SITZUNGS_GEHEIMNIS, workosApiBase: WORKOS_BASIS, workosManagementApiKey: WORKOS_VERWALTUNG });
  Object.assign(config.telephony, { telnyxApiKey: TELNYX_RESERVIERUNG_SCHLUESSEL, telnyxApiBase: TELNYX_BASIS });
  withStripeStub = makeStripeStub(config, STRIPE_ABGLEICH_SCHLUESSEL);
});

function stelleUhr(zeitpunkt) {
  steuereTestUhr({ art: "anhalten" });
  steuereTestUhr({ art: "vorstellen", ms: Date.parse(zeitpunkt) - jetztMs() });
}

function verstrichen(ms) {
  const signal = AbortSignal.timeout(ms);
  return new Promise((weiter) => signal.addEventListener("abort", weiter, { once: true }));
}

function anbieterAttrappe() {
  const nichts = async () => {};
  const stand = { abos: [stripeAbo({ id: ERSTES_ABO })], sitzungen: [], ereignisse: [], anfragen: [], beimAnlegenDerKasse: nichts, beimWorkosLoeschen: nichts };
  stand.setzeAbos = (liste) => {
    stand.abos = liste;
  };
  stand.setzeEreignisse = (liste) => {
    stand.ereignisse = liste;
  };
  stand.waehrendKasseEntsteht = (arbeit) => {
    stand.beimAnlegenDerKasse = arbeit;
  };
  stand.waehrendWorkosLoescht = (arbeit) => {
    stand.beimWorkosLoeschen = arbeit;
  };
  stand.workosLoeschungen = () =>
    stand.anfragen.filter((a) => a.origin === WORKOS_BASIS && a.methode === "DELETE").map((a) => decodeURIComponent(a.pfad.slice(NUTZER_PFAD.length)));
  const liste = (daten) => Response.json({ object: "list", data: daten, has_more: false });
  const kasseAnlegen = async () => {
    await stand.beimAnlegenDerKasse();
    const sitzung = { id: KASSE, object: "checkout.session", status: "open", client_secret: `${KASSE}_secret_erfunden` };
    stand.sitzungen.push(sitzung);
    return Response.json(sitzung);
  };
  const anmeldungLoeschen = async () => {
    await stand.beimWorkosLoeschen();
    return new Response(null, { status: HTTP_OK });
  };
  const wege = [
    { passt: (z, m) => m === "GET" && z.pathname === "/v1/subscriptions", antwort: () => liste(stand.abos) },
    { passt: (z, m) => m === "GET" && z.pathname === "/v1/checkout/sessions", antwort: () => liste(stand.sitzungen) },
    { passt: (z, m) => m === "POST" && z.pathname === "/v1/checkout/sessions", antwort: kasseAnlegen },
    { passt: (z, m) => m === "GET" && z.pathname === "/v1/events", antwort: () => liste(stand.ereignisse) },
    { passt: (z, m) => z.origin === TELNYX_BASIS && m === "DELETE", antwort: () => Response.json({}, { status: HTTP_OK }) },
    { passt: (z, m) => z.origin === WORKOS_BASIS && m === "DELETE", antwort: anmeldungLoeschen },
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

async function kundeMitAboUndNummer({ db, store, runner }) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [TENANT]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $2)`, [TENANT, SUB]);
  await db.query(`INSERT INTO number (id, tenant_id, e164, provider, status, provider_number_id) VALUES ($1, $2, '+4930555000881', 'telnyx', 'active', $3)`, [
    NUMMER_ID,
    TENANT,
    ANBIETER_NUMMER_ID,
  ]);
  await store.init();
  await store.setTenantSubscription(TENANT, { dauerhaft: true, zustand: "aktiv", planSlug: "starter", subscriptionId: ERSTES_ABO, cancelAtPeriodEnd: false });
  const accounts = webAuth.makeAccounts(runner);
  const { tenantId } = await accounts.upsertOnFirstLogin({ sub: SUB, email: MAIL });
  if (tenantId !== TENANT) throw new Error(`Testaufbau: Konto zeigt auf ${tenantId} statt ${TENANT}`);
  await store.setTenantStripe(TENANT, { customerId: STRIPE_KUNDE });
  await accounts.setStatus(TENANT, "active");
}

function anfrageSenden(basis, { pfad, methode, kopf = {}, rumpf }) {
  const ziel = new URL(`${basis}${pfad}`);
  return new Promise((fertig, scheitern) => {
    const anfrage = anfrageMitFrist({ hostname: ziel.hostname, port: ziel.port, path: ziel.pathname, method: methode, headers: kopf }, (antwort) => {
      antwort.resume();
      antwort.on("end", () => fertig({ status: antwort.statusCode }));
    });
    anfrage.on("error", scheitern);
    anfrage.end(rumpf);
  });
}

function signiertSenden(basis, ereignis) {
  const rumpf = JSON.stringify(ereignis);
  const zeit = Math.floor(jetztMs() / MS_PER_S);
  const mac = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  const kopf = { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(rumpf), "Stripe-Signature": `t=${zeit},v1=${mac}` };
  return anfrageSenden(basis, { pfad: WEBHOOK_PFAD, methode: "POST", kopf, rumpf });
}

const meldung = (typ, objekt) => ({
  id: `evt_wiederzahlung_${crypto.randomUUID()}`,
  type: typ,
  created: Math.floor(jetztMs() / MS_PER_S),
  data: { object: { customer: STRIPE_KUNDE, metadata: { tenant_ref: TENANT }, ...objekt } },
});
const aboEndet = (kennung) => meldung("customer.subscription.deleted", { object: "subscription", id: kennung, status: "canceled" });
const checkoutBezahlt = () => meldung("checkout.session.completed", { object: "checkout.session", id: KASSE, subscription: NEUES_ABO, status: "complete" });

async function hermesStarten({ db, store, runner }) {
  const app = express();
  installGlobalMiddleware({ app, config });
  const laeufe = new Map();
  const mitWarteschlange = await stripeKundenWarteschlangeFuer(wireWebLogin);
  const { zeitplaeneAnmelden, arbeiteStripeKundenAb } = await mitWarteschlange({
    sendeAlarm: () => {},
    app,
    config,
    store,
    audit: () => {},
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    createPortalRunner: () => runner,
    stripeWebhookPath: WEBHOOK_PFAD,
    appPath: "/app",
    messaging: () => ({ sendSms: async () => {} }),
    zeitplan: { plane: async (name, _intervallMs, { lauf }) => laeufe.set(name, lauf) },
    nummern: { freigabe: nummernFreigabe, abgleich: runNummernAbgleich },
  });
  await zeitplaeneAnmelden();
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, "127.0.0.1", () => fertig(laufend));
  });
  return {
    basis: `${LOKAL}${server.address().port}`,
    arbeiteStripeKundenAb,
    lauf: async (name) => {
      const lauf = laeufe.get(name);
      assert.equal(typeof lauf, "function", `wireWebLogin meldet den Zeitplan ${name} an`);
      await db.query(`SELECT set_config('app.current_tenant', 'owner', false)`);
      await lauf();
    },
    schliessen: () => new Promise((zu) => server.close(zu)),
  };
}

async function mandantszeile(db) {
  const { rows } = await db.query(`SELECT status, abo_zustand, suspended_at FROM tenant WHERE id = $1`, [TENANT]);
  return rows[0] ?? null;
}

async function anmeldungen(db) {
  const { rows } = await db.query(`SELECT sub FROM account WHERE tenant_id = $1`, [TENANT]);
  return rows.map((zeile) => zeile.sub);
}

async function auditZeilen(db) {
  const { rows } = await db.query(`SELECT tenant_id FROM audit_log WHERE action = $1 AND tenant_id = $2`, [AUDIT_AKTION, TENANT]);
  return rows;
}

const WEGE = [
  {
    name: "Stripe-Webhook (customer.subscription.deleted, checkout.session.completed)",
    aboEnde: (h, kennung) => h.sende(aboEndet(kennung)),
    wiederBezahlt: (h) => h.sende(checkoutBezahlt()),
  },
  {
    name: "Abgleich abgleich (Ereignisliste von Stripe)",
    aboEnde: (h, kennung) => h.abgleich([aboEndet(kennung)]),
    wiederBezahlt: (h) => h.abgleich([checkoutBezahlt()]),
  },
];

function mitHermes(ablauf) {
  const anbieter = anbieterAttrappe();
  return withStripeStub(anbieter.fetch, async () => {
    stelleUhr(START);
    const db = await testdatenbankAlsRolleOhneSuperuser();
    const runner = { withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }) };
    const store = makePgStoreMitSperre(runner);
    await store.init();
    const hermes = await hermesStarten({ db, store, runner });
    const melde = async (ereignis) => {
      const antwort = await signiertSenden(hermes.basis, ereignis);
      await hermes.arbeiteStripeKundenAb();
      return antwort;
    };
    try {
      await kundeMitAboUndNummer({ db, store, runner });
      return await ablauf({
        db,
        anbieter,
        basis: hermes.basis,
        melde,
        anmelden: async () => {
          const { id } = await webAuth.makeSessions(runner).create({ sub: SUB, tenantId: TENANT, ttlSeconds: SITZUNG_TTL_S });
          return `${webAuth.SESSION_COOKIE_NAME}=${encodeURIComponent(webAuth.signValue(id, WEB_SITZUNGS_GEHEIMNIS))}`;
        },
        sende: async (ereignis) => {
          const antwort = await melde(ereignis);
          assert.equal(antwort.status, HTTP_OK, `der Stripe-Webhook nimmt ${ereignis.type} an`);
        },
        abgleich: async (ereignisse) => {
          anbieter.setzeEreignisse(ereignisse);
          await hermes.lauf(ABGLEICH);
          anbieter.setzeEreignisse([]);
        },
        kontoLoeschLauf: async (zeitpunkt) => {
          stelleUhr(zeitpunkt);
          await hermes.lauf(KONTO_LOESCHEN);
        },
      });
    } finally {
      await hermes.schliessen();
    }
  });
}

async function bleibtErhalten(h, wann) {
  assert.ok(await mandantszeile(h.db), `${wann}: der Mandant ist noch da`);
  assert.deepEqual(await anmeldungen(h.db), [SUB], `${wann}: die Anmeldung ist noch da`);
  assert.deepEqual(h.anbieter.workosLoeschungen(), [], `${wann}: kein DELETE an WorkOS`);
  assert.deepEqual(await auditZeilen(h.db), [], `${wann}: keine Löschung im audit_log`);
}

for (const weg of WEGE) {
  test(`K2 über ${weg.name}: zahlt der Kunde 3 Monate nach dem Abo-Ende wieder, wird nichts gelöscht; endet das neue Abo, zählen die 12 Monate ab diesem Ende neu`, async () => {
    await mitHermes(async (h) => {
      stelleUhr(ERSTE_SPERRE);
      h.anbieter.setzeAbos([stripeAbo({ id: ERSTES_ABO, status: "canceled" })]);
      await weg.aboEnde(h, ERSTES_ABO);
      assert.deepEqual(
        await mandantszeile(h.db),
        { status: "suspended", abo_zustand: "beendet", suspended_at: ERSTE_SPERRE },
        "Ausgangslage: das erste Abo ist beendet, die Sperre beginnt am 2025-12-24",
      );

      stelleUhr(WIEDER_BEZAHLT);
      h.anbieter.setzeAbos([stripeAbo({ id: ERSTES_ABO, status: "canceled" }), stripeAbo({ id: NEUES_ABO })]);
      await weg.wiederBezahlt(h);
      assert.deepEqual(await mandantszeile(h.db), { status: "active", abo_zustand: "aktiv", suspended_at: null }, "nach der Wiederzahlung ist das Konto aktiv und ohne Sperre");

      stelleUhr(NEUES_ABO_ENDET);
      h.anbieter.setzeAbos([stripeAbo({ id: ERSTES_ABO, status: "canceled" }), stripeAbo({ id: NEUES_ABO, status: "canceled" })]);
      await weg.aboEnde(h, NEUES_ABO);
      assert.deepEqual(
        await mandantszeile(h.db),
        { status: "suspended", abo_zustand: "beendet", suspended_at: NEUES_ABO_ENDET },
        "das Ende des neuen Abos beginnt eine neue Sperre am 2026-06-24",
      );

      await h.kontoLoeschLauf(ZWOELF_MONATE_NACH_ERSTER_SPERRE);
      await bleibtErhalten(h, "12 Monate nach der ersten Sperre");

      await h.kontoLoeschLauf(TAG_VOR_ABLAUF_DER_NEUEN_SPERRE);
      await bleibtErhalten(h, "einen Tag bevor die neue Sperre 12 Monate alt ist");

      await h.kontoLoeschLauf(ZWOELF_MONATE_NACH_NEUER_SPERRE);
      assert.equal(await mandantszeile(h.db), null, "12 Monate nach der neuen Sperre ist der Mandant gelöscht");
      assert.deepEqual(await anmeldungen(h.db), [], "die Anmeldung ist gelöscht");
      assert.deepEqual(h.anbieter.workosLoeschungen(), [SUB], "WorkOS bekommt genau ein DELETE für die Anmeldung");
      assert.equal((await auditZeilen(h.db)).length, 1, "die Löschung steht einmal im audit_log");
    });
  });
}

async function erstesAboBeenden(h) {
  stelleUhr(ERSTE_SPERRE);
  h.anbieter.setzeAbos([stripeAbo({ id: ERSTES_ABO, status: "canceled" })]);
  await h.sende(aboEndet(ERSTES_ABO));
  assert.equal((await mandantszeile(h.db)).suspended_at, ERSTE_SPERRE, "Ausgangslage: die 12 Monate beginnen mit dem Ende des Abos");
}

test("Öffnet ein Kunde seine Kasse, während der Löschlauf sein abgelaufenes Konto erreicht, bekommt er sie, und Konto und WorkOS-Anmeldung bleiben", async () => {
  await mitHermes(async (h) => {
    await erstesAboBeenden(h);
    stelleUhr(ZWOELF_MONATE_NACH_ERSTER_SPERRE);
    const cookie = await h.anmelden();
    let loeschlauf;
    h.anbieter.waehrendKasseEntsteht(async () => {
      loeschlauf = h.kontoLoeschLauf(ZWOELF_MONATE_NACH_ERSTER_SPERRE);
      await Promise.race([loeschlauf, verstrichen(GEGENSEITE_DARF_ARBEITEN_MS)]);
    });

    const antwort = await request("POST", `${h.basis}${KASSE_PFAD}`, { cookie, body: { plan: "starter", sprache: "de" } });
    assert.ok(loeschlauf, `Testaufbau: der Löschlauf startet, während Stripe die Kasse anlegt (Antwort: ${antwort.status} ${antwort.body})`);
    await loeschlauf;

    assert.equal(antwort.status, HTTP_OK, `der Kunde bekommt seine Kasse: ${antwort.body}`);
    assert.equal(JSON.parse(antwort.body).kasse, KASSE);
    await bleibtErhalten(h, "nach dem Löschlauf mit offener Kasse");
  });
});

test("Meldet Stripe eine Zahlung, während WorkOS gerade die Anmeldung des Kunden löscht, bleibt kein halb gelöschtes Konto: Mandant ohne Anmeldung gibt es nicht", async () => {
  await mitHermes(async (h) => {
    await erstesAboBeenden(h);
    let zahlungsmeldung;
    h.anbieter.waehrendWorkosLoescht(async () => {
      h.anbieter.setzeAbos([stripeAbo({ id: ERSTES_ABO, status: "canceled" }), stripeAbo({ id: NEUES_ABO })]);
      zahlungsmeldung = h.melde(checkoutBezahlt());
      await Promise.race([zahlungsmeldung, verstrichen(GEGENSEITE_DARF_ARBEITEN_MS)]);
    });

    await h.kontoLoeschLauf(ZWOELF_MONATE_NACH_ERSTER_SPERRE);
    assert.ok(zahlungsmeldung, "Testaufbau: die Zahlung wird gemeldet, während WorkOS die Anmeldung löscht");
    await zahlungsmeldung;

    assert.deepEqual(h.anbieter.workosLoeschungen(), [SUB], "Ausgangslage: die Anmeldung bei WorkOS ist gelöscht");
    assert.equal(await mandantszeile(h.db), null, "ohne Anmeldung bei WorkOS bleibt auch kein Mandant zurück, in den der Kunde nicht mehr hineinkommt");
    assert.deepEqual(await anmeldungen(h.db), [], "auch in Hermes bleibt keine Anmeldung zurück");
  });
});
