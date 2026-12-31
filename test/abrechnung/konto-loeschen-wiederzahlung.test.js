import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import express from "express";
import { weltDerDatei } from "../gemeinsam/datei-kontext.js";
import { stripeKundenWarteschlangeFuer } from "../gemeinsam/stripe-kunden-warteschlange.js";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";
import { andereInstanzHaeltSperre, sperreFuerAndereInstanzen } from "../gemeinsam/fremde-abrechnungssperre.js";
import anfrageMitFrist from "../gemeinsam/anfrage-mit-frist.mjs";
import { STRIPE_ABGLEICH_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS, TELNYX_RESERVIERUNG_SCHLUESSEL, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { PREIS_JE_TARIF, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";

const KONTO_LOESCHEN = "konto-loeschen";
const ABGLEICH = "abgleich";
const WEBHOOK_PFAD = "/webhooks/stripe";
const WORKOS_BASIS = "https://api.workos.test";
const WORKOS_VERWALTUNG = "wm-wiederzahlung";
const TELNYX_BASIS = "https://api.telnyx.test";
const NUTZER_PFAD = "/user_management/users/";
const LOKAL = "http://127.0.0.1:";
const HTTP_OK = 200;
const HTTP_NICHT_DA = 404;
const MS_PER_S = 1000;
const AUDIT_AKTION = "konto_geloescht_nach_frist";

function zeitplanAb(jahr) {
  return {
    BEGINN: `${jahr}-06-01T10:00:00.000Z`,
    ERSTE_SPERRE: `${jahr}-12-24T10:00:00.000Z`,
    WIEDER_BEZAHLT: `${jahr + 1}-03-24T10:00:00.000Z`,
    NEUES_ABO_ENDET: `${jahr + 1}-06-24T10:00:00.000Z`,
    ZWOELF_MONATE_NACH_ERSTER_SPERRE: `${jahr + 1}-12-24T10:00:00.000Z`,
    TAG_VOR_ABLAUF_DER_NEUEN_SPERRE: `${jahr + 2}-06-23T10:00:00.000Z`,
    ZWOELF_MONATE_NACH_NEUER_SPERRE: `${jahr + 2}-06-24T10:00:00.000Z`,
  };
}

const [{ config }, { wireWebLogin }, { installGlobalMiddleware }, webAuth, { makePgStoreMitSperre, oeffneFassadeAufTestdatenbank, testdatenbankAlsRolleOhneSuperuser }, { nummernFreigabe, runNummernAbgleich }, { steuereTestUhr, jetztMs }] =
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
const withStripeStub = makeStripeStub(config, STRIPE_ABGLEICH_SCHLUESSEL);
const { speicher: fassade, db: sperrDatenbank } = await oeffneFassadeAufTestdatenbank();

function stelleUhr(zeitpunkt) {
  steuereTestUhr({ art: "anhalten" });
  steuereTestUhr({ art: "vorstellen", ms: Date.parse(zeitpunkt) - jetztMs() });
}

function anbieterAttrappe() {
  const beiStripe = new Map();
  const workosLoeschungen = [];
  const beimWorkosLoeschen = new Map();
  let ereignisse = [];
  const liste = (daten) => Response.json({ object: "list", data: daten, has_more: false });
  const bestandVon = (ziel) => beiStripe.get(ziel.searchParams.get("customer")) ?? { abos: [], sitzungen: [] };
  const anmeldungLoeschen = async (ziel) => {
    const sub = decodeURIComponent(ziel.pathname.slice(NUTZER_PFAD.length));
    workosLoeschungen.push(sub);
    await beimWorkosLoeschen.get(sub)?.();
    return new Response(null, { status: HTTP_OK });
  };
  const wege = [
    { passt: (z, m) => m === "GET" && z.pathname === "/v1/subscriptions", antwort: (ziel) => liste(bestandVon(ziel).abos) },
    { passt: (z, m) => m === "GET" && z.pathname === "/v1/checkout/sessions", antwort: (ziel) => liste(bestandVon(ziel).sitzungen) },
    { passt: (z, m) => m === "GET" && z.pathname === "/v1/events", antwort: () => liste(ereignisse) },
    { passt: (z, m) => z.origin === TELNYX_BASIS && m === "DELETE", antwort: () => Response.json({}, { status: HTTP_OK }) },
    { passt: (z, m) => z.origin === WORKOS_BASIS && m === "DELETE", antwort: anmeldungLoeschen },
  ];
  return {
    setzeEreignisse(neue) {
      ereignisse = neue;
    },
    fuer: ({ sub, stripeKunde }) => ({
      setzeBestand: ({ abos, sitzungen = [] }) => beiStripe.set(stripeKunde, { abos, sitzungen }),
      waehrendWorkosLoescht: (arbeit) => beimWorkosLoeschen.set(sub, arbeit),
      workosLoeschungen: () => workosLoeschungen.filter((geloescht) => geloescht === sub),
    }),
    fetch: async (url, optionen = {}) => {
      const ziel = new URL(String(url));
      const methode = (optionen.method ?? "GET").toUpperCase();
      const weg = wege.find((eintrag) => eintrag.passt(ziel, methode));
      return weg ? weg.antwort(ziel) : new Response("{}", { status: HTTP_NICHT_DA });
    },
  };
}

function kundeNamens(name, nummer) {
  const sub = `wiederzahlung-${name}`;
  return {
    sub,
    mandant: `t_${sub}`,
    email: `${sub}@wiederzahlung.invalid`,
    stripeKunde: `cus_${name}`,
    erstesAbo: `sub_${name}_erst`,
    neuesAbo: `sub_${name}_neu`,
    kasse: `cs_${name}`,
    nummer: `+49305550008${nummer}`,
  };
}

async function kundeMitAboUndNummer({ db, store, runner }, { sub, mandant, email, stripeKunde, erstesAbo, nummer }) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [mandant]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $2)`, [mandant, sub]);
  await db.query(`INSERT INTO number (id, tenant_id, e164, provider, status, provider_number_id) VALUES ($1, $2, $3, 'telnyx', 'active', $4)`, [
    `num_${sub}`,
    mandant,
    nummer,
    `pnum_${sub}`,
  ]);
  await store.setTenantSubscription(mandant, { dauerhaft: true, zustand: "aktiv", planSlug: "starter", subscriptionId: erstesAbo, cancelAtPeriodEnd: false });
  const accounts = webAuth.makeAccounts(runner);
  const { tenantId } = await accounts.upsertOnFirstLogin({ sub, email });
  if (tenantId !== mandant) throw new Error(`Testaufbau: Konto zeigt auf ${tenantId} statt ${mandant}`);
  await store.setTenantStripe(mandant, { customerId: stripeKunde });
  await accounts.setStatus(mandant, "active");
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

const meldung = ({ stripeKunde, mandant }, typ, objekt) => ({
  id: `evt_wiederzahlung_${crypto.randomUUID()}`,
  type: typ,
  created: Math.floor(jetztMs() / MS_PER_S),
  data: { object: { customer: stripeKunde, metadata: { tenant_ref: mandant }, ...objekt } },
});
const aboEndet = (kunde, kennung) => meldung(kunde, "customer.subscription.deleted", { object: "subscription", id: kennung, status: "canceled" });
const checkoutBezahlt = (kunde) => meldung(kunde, "checkout.session.completed", { object: "checkout.session", id: kunde.kasse, subscription: kunde.neuesAbo, status: "complete" });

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

const anbieter = anbieterAttrappe();

async function oeffneWelt(_kontext, ablauf) {
  return withStripeStub(anbieter.fetch, async () => {
    const db = await testdatenbankAlsRolleOhneSuperuser();
    const runner = { withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (sql) => db.exec(sql) }) };
    const store = makePgStoreMitSperre(runner);
    store.stripeEreignisRegister = fassade.stripeEreignisRegister;
    await store.init();
    const hermes = await hermesStarten({ db, store, runner });
    try {
      return await ablauf({ db, store, runner, hermes });
    } finally {
      await hermes.schliessen();
    }
  });
}

const { db, store, runner, hermes } = await weltDerDatei(oeffneWelt);

async function sende(ereignis) {
  const antwort = await signiertSenden(hermes.basis, ereignis);
  await hermes.arbeiteStripeKundenAb();
  assert.equal(antwort.status, HTTP_OK, `der Stripe-Webhook nimmt ${ereignis.type} an`);
}

async function gleicheAb(ereignis) {
  anbieter.setzeEreignisse([ereignis]);
  await hermes.lauf(ABGLEICH);
  anbieter.setzeEreignisse([]);
}

async function kontoLoeschLauf(zeitpunkt) {
  stelleUhr(zeitpunkt);
  await hermes.lauf(KONTO_LOESCHEN);
}

async function zahlenderKunde(name, { nummer, jahr }) {
  const kunde = kundeNamens(name, nummer);
  const zeiten = zeitplanAb(jahr);
  const beiAnbietern = anbieter.fuer(kunde);
  stelleUhr(zeiten.BEGINN);
  beiAnbietern.setzeBestand({ abos: [stripeAbo({ id: kunde.erstesAbo })] });
  await kundeMitAboUndNummer({ db, store, runner }, kunde);
  return { ...kunde, zeiten, beiAnbietern, beendet: (abo) => stripeAbo({ id: abo, status: "canceled" }) };
}

async function mandantszeile({ mandant }) {
  const { rows } = await db.query(`SELECT status, abo_zustand, suspended_at FROM tenant WHERE id = $1`, [mandant]);
  return rows[0] ?? null;
}

async function anmeldungen({ mandant }) {
  const { rows } = await db.query(`SELECT sub FROM account WHERE tenant_id = $1`, [mandant]);
  return rows.map((zeile) => zeile.sub);
}

async function auditZeilen({ mandant }) {
  const { rows } = await db.query(`SELECT tenant_id FROM audit_log WHERE action = $1 AND tenant_id = $2`, [AUDIT_AKTION, mandant]);
  return rows;
}

const WEGE = [
  { name: "Stripe-Webhook (customer.subscription.deleted, checkout.session.completed)", kennung: "webhook", nummer: 1, jahr: 2025, melde: sende },
  { name: "Abgleich abgleich (Ereignisliste von Stripe)", kennung: "abgleich", nummer: 2, jahr: 2029, melde: gleicheAb },
];

async function bleibtErhalten(kunde, wann) {
  assert.ok(await mandantszeile(kunde), `${wann}: der Mandant ist noch da`);
  assert.deepEqual(await anmeldungen(kunde), [kunde.sub], `${wann}: die Anmeldung ist noch da`);
  assert.deepEqual(kunde.beiAnbietern.workosLoeschungen(), [], `${wann}: kein DELETE an WorkOS`);
  assert.deepEqual(await auditZeilen(kunde), [], `${wann}: keine Löschung im audit_log`);
}

for (const { name, kennung, nummer, jahr, melde } of WEGE) {
  test(`K2 über ${name}: zahlt der Kunde 3 Monate nach dem Abo-Ende wieder, wird nichts gelöscht; endet das neue Abo, zählen die 12 Monate ab diesem Ende neu`, async () => {
    const kunde = await zahlenderKunde(kennung, { nummer, jahr });
    const { zeiten, beiAnbietern, beendet, erstesAbo, neuesAbo } = kunde;

    stelleUhr(zeiten.ERSTE_SPERRE);
    beiAnbietern.setzeBestand({ abos: [beendet(erstesAbo)] });
    await melde(aboEndet(kunde, erstesAbo));
    assert.deepEqual(
      await mandantszeile(kunde),
      { status: "suspended", abo_zustand: "beendet", suspended_at: zeiten.ERSTE_SPERRE },
      "Ausgangslage: das erste Abo ist beendet, die Sperre beginnt am 24.12.",
    );

    stelleUhr(zeiten.WIEDER_BEZAHLT);
    beiAnbietern.setzeBestand({ abos: [beendet(erstesAbo), stripeAbo({ id: neuesAbo })] });
    await melde(checkoutBezahlt(kunde));
    assert.deepEqual(await mandantszeile(kunde), { status: "active", abo_zustand: "aktiv", suspended_at: null }, "nach der Wiederzahlung ist das Konto aktiv und ohne Sperre");

    stelleUhr(zeiten.NEUES_ABO_ENDET);
    beiAnbietern.setzeBestand({ abos: [beendet(erstesAbo), beendet(neuesAbo)] });
    await melde(aboEndet(kunde, neuesAbo));
    assert.deepEqual(
      await mandantszeile(kunde),
      { status: "suspended", abo_zustand: "beendet", suspended_at: zeiten.NEUES_ABO_ENDET },
      "das Ende des neuen Abos beginnt am 24.06. des Folgejahres eine neue Sperre",
    );

    await kontoLoeschLauf(zeiten.ZWOELF_MONATE_NACH_ERSTER_SPERRE);
    await bleibtErhalten(kunde, "12 Monate nach der ersten Sperre");

    await kontoLoeschLauf(zeiten.TAG_VOR_ABLAUF_DER_NEUEN_SPERRE);
    await bleibtErhalten(kunde, "einen Tag bevor die neue Sperre 12 Monate alt ist");

    await kontoLoeschLauf(zeiten.ZWOELF_MONATE_NACH_NEUER_SPERRE);
    assert.equal(await mandantszeile(kunde), null, "12 Monate nach der neuen Sperre ist der Mandant gelöscht");
    assert.deepEqual(await anmeldungen(kunde), [], "die Anmeldung ist gelöscht");
    assert.deepEqual(beiAnbietern.workosLoeschungen(), [kunde.sub], "WorkOS bekommt genau ein DELETE für die Anmeldung");
    assert.equal((await auditZeilen(kunde)).length, 1, "die Löschung steht einmal im audit_log");
  });
}

async function kundeMitBeendetemAbo(name, angaben) {
  const kunde = await zahlenderKunde(name, angaben);
  const { zeiten, beiAnbietern, beendet, erstesAbo } = kunde;
  stelleUhr(zeiten.ERSTE_SPERRE);
  beiAnbietern.setzeBestand({ abos: [beendet(erstesAbo)] });
  await sende(aboEndet(kunde, erstesAbo));
  assert.equal((await mandantszeile(kunde)).suspended_at, zeiten.ERSTE_SPERRE, "Ausgangslage: die 12 Monate beginnen mit dem Ende des Abos");
  return kunde;
}

for (const { waehrend, name, nummer, jahr, vorgang, danachBeiStripe } of [
  {
    waehrend: "Öffnet der Kunde auf einem anderen Server gerade seine Kasse",
    name: "kasse",
    nummer: 3,
    jahr: 2033,
    vorgang: "checkout",
    danachBeiStripe: ({ beendet, erstesAbo, kasse }) => ({ abos: [beendet(erstesAbo)], sitzungen: [{ id: kasse, object: "checkout.session", status: "open" }] }),
  },
  {
    waehrend: "Verarbeitet ein anderer Server gerade die Zahlung des Kunden",
    name: "zahlung",
    nummer: 4,
    jahr: 2037,
    vorgang: "abgleich",
    danachBeiStripe: ({ beendet, erstesAbo, neuesAbo }) => ({ abos: [beendet(erstesAbo), stripeAbo({ id: neuesAbo })] }),
  },
]) {
  test(`${waehrend}, wenn der Löschlauf sein abgelaufenes Konto erreicht, bleiben Konto und WorkOS-Anmeldung`, async (t) => {
    const kunde = await kundeMitBeendetemAbo(name, { nummer, jahr });
    const andereInstanz = await andereInstanzHaeltSperre(t, sperrDatenbank, `${vorgang}:${kunde.mandant}`);
    const loeschlauf = kontoLoeschLauf(kunde.zeiten.ZWOELF_MONATE_NACH_ERSTER_SPERRE);
    await andereInstanz.bisHermesDaranWartet(loeschlauf);

    kunde.beiAnbietern.setzeBestand(danachBeiStripe(kunde));
    await andereInstanz.freigeben();
    await loeschlauf;

    await bleibtErhalten(kunde, "nach dem Löschlauf");
    await andereInstanz.beheben();
  });
}

test("Während WorkOS die Anmeldung eines abgelaufenen Kontos löscht, kann kein anderer Server eine Zahlung dieses Kunden verarbeiten: Es bleibt kein bezahltes Konto ohne Anmeldung", async () => {
  const kunde = await kundeMitBeendetemAbo("waehrend-workos", { nummer: 5, jahr: 2041 });
  const sperreJeLoeschung = [];
  kunde.beiAnbietern.waehrendWorkosLoescht(async () => {
    sperreJeLoeschung.push(await sperreFuerAndereInstanzen(sperrDatenbank, `abgleich:${kunde.mandant}`));
  });

  await kontoLoeschLauf(kunde.zeiten.ZWOELF_MONATE_NACH_ERSTER_SPERRE);

  assert.deepEqual(kunde.beiAnbietern.workosLoeschungen(), [kunde.sub], "Ausgangslage: der Löschlauf löscht die Anmeldung bei WorkOS");
  assert.deepEqual(sperreJeLoeschung, ["belegt"], `die Sperre abgleich:${kunde.mandant}, solange WorkOS löscht`);
  assert.equal(await mandantszeile(kunde), null, "danach ist auch der Mandant gelöscht");
});
