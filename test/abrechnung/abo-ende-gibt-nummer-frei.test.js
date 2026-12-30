import { test, before } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import express from "express";
import { stripeKundenWarteschlangeFuer } from "../gemeinsam/stripe-kunden-warteschlange.js";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";
import anfrageMitFrist from "../gemeinsam/anfrage-mit-frist.mjs";
import {
  STRIPE_ABGLEICH_SCHLUESSEL,
  STRIPE_ROUTEN_GEHEIMNIS,
  TELNYX_RESERVIERUNG_SCHLUESSEL,
  WEB_SITZUNGS_GEHEIMNIS,
} from "../gemeinsam/erfundene-geheimnisse.js";
import { PERIODE, PREIS_JE_TARIF, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";

const KUNDE_SUB = "abo-ende-kunde";
const KUNDE_TENANT = `t_${KUNDE_SUB}`;
const KUNDE_MAIL = "kunde@abo-ende.invalid";
const STRIPE_KUNDE = "cus_abo_ende";
const NUMMER = "+4930555000771";
const NUMMER_ID = "num_abo_ende";
const ANBIETER_NUMMER_ID = "pnum_abo_ende";
const ZIEL = "+4930555000772";
const ABO = "sub_abo_ende";
const NEUES_ABO = "sub_abo_ende_neu";
const FREMDES_ABO = "sub_abo_ende_fremd";
const WEBHOOK_PFAD = "/webhooks/stripe";
const WORKOS_BASIS = "https://api.workos.test";
const WORKOS_VERWALTUNG = "wm-abo-ende";
const TELNYX_BASIS = "https://api.telnyx.test";
const LOKAL = "http://127.0.0.1:";
const SITZUNG_DAUER_S = 3600;
const MS_PER_S = 1000;
const HTTP_OK = 200;
const HTTP_FEHLER = 500;
const VERTRAGSENDE_LAUF = "contract-end";
const MELDUNG_ERSTELLT_S = PERIODE.beginn;

let config, wireWebLogin, installGlobalMiddleware, webAuth, makePgTestStore, withStripeStub, nummernFreigabe, runNummernAbgleich;

before(async () => {
  [{ config }, { wireWebLogin }, { installGlobalMiddleware }, webAuth, { makePgTestStore }, { nummernFreigabe, runNummernAbgleich }] =
    await importNachUmgebung(
      { VOICE_TARIFF_DEFAULT_CENTS: "6" },
      () => import("../../src/config.ts"),
      () => import("../../src/wiring/web-login.js"),
      () => import("../../src/app.js"),
      () => import("../../src/kundenkonto/web-auth.js"),
      () => import("../pg-helpers.js"),
      () => import("../../src/nummern/eingang.ts"),
    );
  const { makeStripeStub } = await import("../helpers.js");
  Object.assign(config.billing, {
    stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
    stripeStarterPriceId: PREIS_JE_TARIF.starter,
    stripeBusinessPriceId: PREIS_JE_TARIF.business,
  });
  Object.assign(config.tenancy, { selfServiceEnabled: true, multiTenant: true });
  Object.assign(config.auth, { sessionSecret: WEB_SITZUNGS_GEHEIMNIS, workosApiBase: WORKOS_BASIS, workosManagementApiKey: WORKOS_VERWALTUNG });
  Object.assign(config.telephony, { telnyxApiKey: TELNYX_RESERVIERUNG_SCHLUESSEL, telnyxApiBase: TELNYX_BASIS });
  withStripeStub = makeStripeStub(config, STRIPE_ABGLEICH_SCHLUESSEL);
});

function anbieterAttrappe(abosBeiStripe) {
  const stand = { abos: abosBeiStripe, telnyxStatus: HTTP_OK, telnyxFreigaben: [], workosLoeschungen: [] };
  const anlaufGeprueft = Promise.withResolvers();
  stand.anlaufGeprueft = anlaufGeprueft.promise;
  stand.setzeAbos = (liste) => {
    stand.abos = liste;
  };
  stand.telnyxAntwortet = (status) => {
    stand.telnyxStatus = status;
  };
  stand.freigabenVergessen = () => {
    stand.telnyxFreigaben.length = 0;
  };
  const aboListe = () => Response.json({ object: "list", data: stand.abos, has_more: false });
  const ereignisListe = () => {
    anlaufGeprueft.resolve();
    return Response.json({ object: "list", data: [], has_more: false });
  };
  const nummerFreigeben = (ziel) => {
    stand.telnyxFreigaben.push(ziel.pathname.split("/").pop());
    return Response.json({}, { status: stand.telnyxStatus });
  };
  const loginLoeschen = (ziel) => {
    stand.workosLoeschungen.push(ziel.pathname);
    return Response.json({}, { status: HTTP_OK });
  };
  const wege = [
    { passt: (ziel, methode) => ziel.pathname === "/v1/subscriptions" && methode === "GET", antwort: aboListe },
    { passt: (ziel, methode) => ziel.pathname === "/v1/events" && methode === "GET", antwort: ereignisListe },
    { passt: (ziel, methode) => ziel.origin === TELNYX_BASIS && methode === "DELETE", antwort: nummerFreigeben },
    { passt: (ziel, methode) => ziel.origin === WORKOS_BASIS && methode === "DELETE", antwort: loginLoeschen },
  ];
  stand.fetch = async (url, optionen = {}) => {
    const ziel = new URL(String(url));
    const methode = (optionen.method ?? "GET").toUpperCase();
    const weg = wege.find((eintrag) => eintrag.passt(ziel, methode));
    return weg ? weg.antwort(ziel) : new Response("{}", { status: 404 });
  };
  return stand;
}

async function kundeMitNummer({ store, db, runner }, kopie) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE_TENANT]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $2)`, [KUNDE_TENANT, KUNDE_SUB]);
  await db.query(
    `INSERT INTO number (id, tenant_id, e164, provider, status, provider_number_id) VALUES ($1, $2, $3, 'telnyx', 'active', $4)`,
    [NUMMER_ID, KUNDE_TENANT, NUMMER, ANBIETER_NUMMER_ID],
  );
  await store.init();
  await store.setTenantSubscription(KUNDE_TENANT, { dauerhaft: true, zustand: "aktiv", planSlug: "starter", ...kopie });
  const accounts = webAuth.makeAccounts(runner);
  const { tenantId } = await accounts.upsertOnFirstLogin({ sub: KUNDE_SUB, email: KUNDE_MAIL });
  if (tenantId !== KUNDE_TENANT) throw new Error(`Testaufbau: Konto zeigt auf ${tenantId} statt ${KUNDE_TENANT}`);
  await store.setTenantStripe(KUNDE_TENANT, { customerId: STRIPE_KUNDE });
  await accounts.setStatus(KUNDE_TENANT, "active");
}

async function sitzungsCookie(runner) {
  const sitzung = await webAuth.makeSessions(runner).create({ sub: KUNDE_SUB, tenantId: KUNDE_TENANT, ttlSeconds: SITZUNG_DAUER_S });
  return `${webAuth.SESSION_COOKIE_NAME}=${encodeURIComponent(webAuth.signValue(sitzung.id, WEB_SITZUNGS_GEHEIMNIS))}`;
}

async function hermesStarten({ store, runner }) {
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
    vertragsendeLauf: () => laeufe.get(VERTRAGSENDE_LAUF)(),
    schliessen: () => new Promise((zu) => server.close(zu)),
  };
}

function anfrageSenden(basis, { pfad, methode, kopf = {}, rumpf }) {
  const ziel = new URL(`${basis}${pfad}`);
  return new Promise((fertig, scheitern) => {
    const anfrage = anfrageMitFrist(
      { hostname: ziel.hostname, port: ziel.port, path: `${ziel.pathname}${ziel.search}`, method: methode, headers: kopf },
      (antwort) => {
        antwort.resume();
        antwort.on("end", () => fertig({ status: antwort.statusCode, ziel: antwort.headers.location, datum: antwort.headers.date }));
      },
    );
    anfrage.on("error", scheitern);
    anfrage.end(rumpf);
  });
}

async function serverSekunden(basis) {
  const { datum } = await anfrageSenden(basis, { pfad: "/", methode: "GET" });
  return Math.floor(Date.parse(datum) / MS_PER_S);
}

async function signiertSenden(basis, ereignis) {
  const rumpf = JSON.stringify(ereignis);
  const zeit = await serverSekunden(basis);
  const mac = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  const kopf = {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(rumpf),
    "Stripe-Signature": `t=${zeit},v1=${mac}`,
  };
  return anfrageSenden(basis, { pfad: WEBHOOK_PFAD, methode: "POST", kopf, rumpf });
}

function meldung(typ, kennung, status) {
  return {
    id: `evt_abo_ende_${crypto.randomUUID()}`,
    type: typ,
    created: MELDUNG_ERSTELLT_S,
    data: { object: { object: "subscription", id: kennung, status, customer: STRIPE_KUNDE, metadata: { tenant_ref: KUNDE_TENANT } } },
  };
}

const aboEnde = (kennung = ABO) => meldung("customer.subscription.deleted", kennung, "canceled");
const aboGeaendert = (kennung, status) => meldung("customer.subscription.updated", kennung, status);
const aboAngelegt = (kennung) => meldung("customer.subscription.created", kennung, "active");

function mitHermes({ abos, kopie }, ablauf) {
  const anbieter = anbieterAttrappe(abos);
  return withStripeStub(anbieter.fetch, async () => {
    const pg = await makePgTestStore();
    const hermes = await hermesStarten(pg);
    await anbieter.anlaufGeprueft;
    await kundeMitNummer(pg, kopie);
    const einzelwert = async (sql) => {
      const { rows } = await pg.db.query(sql, [KUNDE_TENANT]);
      return rows[0]?.wert;
    };
    const melde = async (ereignis) => {
      const antwort = await signiertSenden(hermes.basis, ereignis);
      await hermes.arbeiteStripeKundenAb();
      return antwort;
    };
    const offeneFreigaben = () => pg.store.tenantsPendingContractEndCleanup();
    try {
      return await ablauf({
        ...pg,
        anbieter,
        sende: melde,
        holeMitNeuerSitzung: async (pfad) =>
          anfrageSenden(hermes.basis, { pfad, methode: "GET", kopf: { Cookie: await sitzungsCookie(pg.runner) } }),
        vertragsendeLauf: hermes.vertragsendeLauf,
        nummernstatus: () => einzelwert(`SELECT status AS wert FROM number WHERE tenant_id = $1`),
        kontostatus: () => einzelwert(`SELECT status AS wert FROM tenant WHERE id = $1`),
        kontenImLogin: () => einzelwert(`SELECT count(*)::int AS wert FROM account WHERE tenant_id = $1`),
        freigabeOffen: async () => (await offeneFreigaben()).some((eintrag) => eintrag.id === KUNDE_TENANT),
      });
    } finally {
      await hermes.schliessen();
    }
  });
}

const KOPIE_GEKUENDIGT = { subscriptionId: ABO, cancelAtPeriodEnd: true };
const KOPIE_OHNE_KUENDIGUNG = { subscriptionId: ABO, cancelAtPeriodEnd: false };
const gekuendigtBeiStripe = () => [stripeAbo({ id: ABO, kuendigungZumEnde: true })];
const beendetBeiStripe = (kennung = ABO) => [stripeAbo({ id: kennung, status: "canceled" })];

async function keinLoginGeloescht(h) {
  assert.deepEqual(h.anbieter.workosLoeschungen, [], "kein DELETE an WorkOS /user_management/users/…");
  assert.equal(await h.kontenImLogin(), 1, "das Konto bleibt in der Tabelle account");
}

test("Kriterium 6: Kündigung im Portal, bis zum Periodenende aktiv; beendet Stripe das Abo, wird die Nummer frei, das Konto gesperrt, das Login bleibt", async () => {
  await mitHermes({ abos: gekuendigtBeiStripe(), kopie: KOPIE_OHNE_KUENDIGUNG }, async (h) => {
    assert.equal((await h.sende(aboGeaendert(ABO, "active"))).status, HTTP_OK);
    assert.equal((await h.store.tenantSubscription(KUNDE_TENANT)).zustand, "aktiv", "vorgemerkte Kündigung: bis zum Periodenende aktiv");
    assert.equal((await h.store.tenantSubscription(KUNDE_TENANT)).cancelAtPeriodEnd, true);
    assert.equal(await h.kontostatus(), "active");
    assert.equal(await h.nummernstatus(), "active");

    h.anbieter.setzeAbos(beendetBeiStripe());
    assert.equal((await h.sende(aboEnde())).status, HTTP_OK);

    assert.deepEqual(h.anbieter.telnyxFreigaben, [ANBIETER_NUMMER_ID], "Telnyx bekommt die Freigabe der Nummer");
    assert.equal(await h.nummernstatus(), "released", "die Nummer steht im Speicher auf released");
    assert.equal(await h.kontostatus(), "suspended", "das Konto steht auf suspended");
    assert.equal((await h.holeMitNeuerSitzung("/api/self-service/billing/status")).status, HTTP_OK, "der Kunde erreicht seinen Abrechnungsstand");
    await keinLoginGeloescht(h);
  });
});

test("Kriterium 7: Nichtzahlung ohne vorgemerkte Kündigung, Stripe meldet canceled für das Abo der Kopie, die Nummer wird genauso freigegeben", async () => {
  await mitHermes({ abos: beendetBeiStripe(), kopie: KOPIE_OHNE_KUENDIGUNG }, async (h) => {
    assert.equal((await h.sende(aboEnde())).status, HTTP_OK);

    assert.deepEqual(h.anbieter.telnyxFreigaben, [ANBIETER_NUMMER_ID], "auch ohne vorgemerkte Kündigung gibt das Abo-Ende die Nummer frei");
    assert.equal(await h.nummernstatus(), "released");
    assert.equal(await h.kontostatus(), "suspended");
    assert.equal(await h.freigabeOffen(), false, "kein offener Vermerk nach gelungener Freigabe");
    await keinLoginGeloescht(h);
  });
});

for (const status of ["past_due", "unpaid"]) {
  test(`Kriterium 7: Stripe meldet ${status}, nichts wird freigegeben`, async () => {
    await mitHermes({ abos: [stripeAbo({ id: ABO, status })], kopie: KOPIE_OHNE_KUENDIGUNG }, async (h) => {
      assert.equal((await h.sende(aboGeaendert(ABO, status))).status, HTTP_OK);

      assert.equal((await h.store.tenantSubscription(KUNDE_TENANT)).zustand, "zahlung_offen");
      assert.deepEqual(h.anbieter.telnyxFreigaben, []);
      assert.equal(await h.nummernstatus(), "active");
      await keinLoginGeloescht(h);
    });
  });
}

test("Kriterium 8: die Kopie hat keine Abo-Kennung, Stripe liefert ein beendetes Abo, keine Freigabe und keine Sperre", async () => {
  await mitHermes({ abos: beendetBeiStripe(), kopie: { subscriptionId: null } }, async (h) => {
    assert.equal((await h.sende(aboEnde())).status, HTTP_OK);

    assert.deepEqual(h.anbieter.telnyxFreigaben, [], "ohne Kennung in der Kopie wird keine Nummer freigegeben");
    assert.equal(await h.nummernstatus(), "active");
    assert.equal(await h.kontostatus(), "active", "ohne Kennung in der Kopie wird kein Konto gesperrt");
    await keinLoginGeloescht(h);
  });
});

test("Kriterium 8: Stripe liefert nur ein beendetes Abo mit fremder Kennung, keine Freigabe und keine Sperre", async () => {
  await mitHermes({ abos: beendetBeiStripe(FREMDES_ABO), kopie: KOPIE_OHNE_KUENDIGUNG }, async (h) => {
    assert.equal((await h.sende(aboEnde(FREMDES_ABO))).status, HTTP_OK);

    assert.deepEqual(h.anbieter.telnyxFreigaben, []);
    assert.equal(await h.nummernstatus(), "active");
    assert.equal(await h.kontostatus(), "active");
  });
});

test("Kriterium 9: antwortet Telnyx mit 500, bleibt die Nummer mit offenem Vermerk; der nächste Lauf contract-end gibt sie frei, solange die Kopie beendet ist", async () => {
  await mitHermes({ abos: beendetBeiStripe(), kopie: KOPIE_GEKUENDIGT }, async (h) => {
    h.anbieter.telnyxAntwortet(HTTP_FEHLER);
    assert.equal((await h.sende(aboEnde())).status, HTTP_OK);
    assert.equal(await h.nummernstatus(), "active", "gescheiterte Freigabe: die Nummer bleibt active");
    assert.equal(await h.freigabeOffen(), true, "der Vermerk bleibt offen");

    h.anbieter.telnyxAntwortet(HTTP_OK);
    await h.vertragsendeLauf();

    assert.equal(await h.nummernstatus(), "released", "der Lauf contract-end gibt die Nummer frei");
    assert.equal(await h.freigabeOffen(), false);
    await keinLoginGeloescht(h);
  });
});

test("Kriterium 9: läuft auf der Nummer ein Anruf, bleibt sie; der Lauf contract-end gibt sie erst nach dem Ende des Anrufs frei", async () => {
  await mitHermes({ abos: beendetBeiStripe(), kopie: KOPIE_OHNE_KUENDIGUNG }, async (h) => {
    const anruf = h.store.createCall({ direction: "outbound", from: NUMMER, to: ZIEL, goal: "Test", tenantId: KUNDE_TENANT, provider: "telnyx" });
    await h.store.persistCall(anruf.id);

    assert.equal((await h.sende(aboEnde())).status, HTTP_OK);
    assert.equal(await h.nummernstatus(), "active", "während des Anrufs wird nicht freigegeben");
    assert.equal(await h.freigabeOffen(), true, "der Abo-Ende-Lauf vermerkt die offene Freigabe");

    await h.vertragsendeLauf();
    assert.deepEqual(h.anbieter.telnyxFreigaben, [], "solange der Anruf läuft, geht keine Freigabe an Telnyx");

    await h.store.endCallRecord(anruf.id);
    await h.vertragsendeLauf();

    assert.deepEqual(h.anbieter.telnyxFreigaben, [ANBIETER_NUMMER_ID], "nach dem Ende des Anrufs gibt der Lauf contract-end die Nummer frei");
    assert.equal(await h.nummernstatus(), "released");
    await keinLoginGeloescht(h);
  });
});

async function endeMitGescheiterterFreigabe(h) {
  h.anbieter.telnyxAntwortet(HTTP_FEHLER);
  assert.equal((await h.sende(aboEnde())).status, HTTP_OK);
  assert.equal(await h.freigabeOffen(), true, "Ausgangslage: Freigabe gescheitert, Vermerk offen");
  h.anbieter.telnyxAntwortet(HTTP_OK);
  h.anbieter.freigabenVergessen();
  h.anbieter.setzeAbos([...beendetBeiStripe(), stripeAbo({ id: NEUES_ABO })]);
}

async function nummerBleibtNachNeuemAbo(h) {
  assert.equal((await h.store.tenantSubscription(KUNDE_TENANT)).zustand, "aktiv", "die Kopie zeigt das neue Abo");
  assert.equal(await h.freigabeOffen(), false, "der Abgleich des neuen Abos löscht den Vermerk");
  await h.vertragsendeLauf();
  await h.vertragsendeLauf();
  assert.deepEqual(h.anbieter.telnyxFreigaben, [], "der Lauf contract-end gibt bei laufendem Abo nichts frei");
  assert.equal(await h.nummernstatus(), "active", "die Nummer bleibt active");
  await keinLoginGeloescht(h);
}

test("Kriterium 10: Abo-Ende mit gescheiterter Freigabe, danach meldet Stripe ein neues aktives Abo, der Lauf contract-end gibt nichts frei", async () => {
  await mitHermes({ abos: beendetBeiStripe(), kopie: KOPIE_GEKUENDIGT }, async (h) => {
    await endeMitGescheiterterFreigabe(h);
    assert.equal((await h.sende(aboAngelegt(NEUES_ABO))).status, HTTP_OK);
    await nummerBleibtNachNeuemAbo(h);
  });
});

test("Kriterium 10: Abo-Ende mit gescheiterter Freigabe, danach wird ein neues Abo über den Checkout-Rückweg aktiv, der Lauf contract-end gibt nichts frei", async () => {
  await mitHermes({ abos: beendetBeiStripe(), kopie: KOPIE_GEKUENDIGT }, async (h) => {
    await endeMitGescheiterterFreigabe(h);
    const rueckweg = await h.holeMitNeuerSitzung("/api/self-service/billing/return?session_id=cs_abo_ende_neu&plan=starter");
    assert.ok(rueckweg.status < HTTP_FEHLER, `der Rückweg antwortet ohne Fehler (Status ${rueckweg.status})`);
    await nummerBleibtNachNeuemAbo(h);
  });
});
