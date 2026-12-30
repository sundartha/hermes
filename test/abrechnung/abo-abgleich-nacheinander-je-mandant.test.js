import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import express from "express";
import { stripeKundenWarteschlangeFuer } from "../gemeinsam/stripe-kunden-warteschlange.js";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";
import { andereInstanzHaeltSperre } from "../gemeinsam/fremde-abrechnungssperre.js";
import anfrageMitFrist from "../gemeinsam/anfrage-mit-frist.mjs";
import {
  STRIPE_ABGLEICH_SCHLUESSEL,
  STRIPE_ROUTEN_GEHEIMNIS,
  WEB_SITZUNGS_GEHEIMNIS,
} from "../gemeinsam/erfundene-geheimnisse.js";

const KUNDE_SUB = "nacheinander-kunde";
const MANDANT = `t_${KUNDE_SUB}`;
const ANDERER_MANDANT = "t_nacheinander-anderer";
const STRIPE_KUNDE = "cus_nacheinander";
const STRIPE_BASIS = "https://stripe.nacheinander.invalid";
const STARTER_PREIS = "price_starter_nacheinander";
const WEBHOOK_PFAD = "/webhooks/stripe";
const ABO_LISTE = "/v1/subscriptions";
const LOKAL = "127.0.0.1";
const MS_PER_S = 1000;
const PERIODENBEGINN = 1767225600;
const PERIODENENDE = 1769904000;
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const NUMMER_EINGEREIHT = { ok: true, wert: { reason: "queued" } };

const [
  { config },
  { wireWebLogin },
  { installGlobalMiddleware },
  webAuth,
  { oeffneFassadeAufTestdatenbank },
  { sendBootstrapAlertSms },
] = await importNachUmgebung(
  { VOICE_TARIFF_DEFAULT_CENTS: "6" },
  () => import("../../src/config.ts"),
  () => import("../../src/wiring/web-login.js"),
  () => import("../../src/app.js"),
  () => import("../../src/kundenkonto/web-auth.js"),
  () => import("../pg-helpers.js"),
  () => import("../../src/anrufe/eingang.ts"),
);
Object.assign(config.billing, {
  stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
  stripeSecretKey: STRIPE_ABGLEICH_SCHLUESSEL,
  stripeApiBase: STRIPE_BASIS,
  stripeStarterPriceId: STARTER_PREIS,
  stripeNumberSetupPriceId: "price_einrichtung_nacheinander",
});
Object.assign(config.tenancy, { selfServiceEnabled: true, multiTenant: true });
config.auth.sessionSecret = WEB_SITZUNGS_GEHEIMNIS;
config.server.publicUrl = "https://hermes.nacheinander.invalid";

function laufendesAbo() {
  return {
    id: "sub_nacheinander",
    object: "subscription",
    customer: STRIPE_KUNDE,
    status: "active",
    cancel_at_period_end: false,
    cancel_at: null,
    default_payment_method: null,
    latest_invoice: { total: 1900 },
    items: {
      object: "list",
      data: [
        {
          id: "si_nacheinander",
          price: { id: STARTER_PREIS },
          current_period_start: PERIODENBEGINN,
          current_period_end: PERIODENENDE,
        },
      ],
    },
  };
}

function stripeAttrappe() {
  const abolesungen = [];
  let gleichzeitigOffen = 0;
  let hoechstensGleichzeitig = 0;
  let freigabe = Promise.resolve();
  let weiterlesen = () => {};
  const { promise: ersteLesung, resolve: ersteGekommen } = Promise.withResolvers();
  const { promise: zweiteLesung, resolve: zweiteGekommen } = Promise.withResolvers();
  function ersteLesungAnhalten() {
    ({ promise: freigabe, resolve: weiterlesen } = Promise.withResolvers());
  }
  async function aboListeLesen() {
    const angehalten = freigabe;
    freigabe = Promise.resolve();
    gleichzeitigOffen += 1;
    hoechstensGleichzeitig = Math.max(hoechstensGleichzeitig, gleichzeitigOffen);
    abolesungen.push(gleichzeitigOffen);
    if (abolesungen.length === 1) ersteGekommen();
    else zweiteGekommen();
    await angehalten;
    gleichzeitigOffen -= 1;
    return Response.json({ object: "list", data: [laufendesAbo()], has_more: false });
  }
  async function fetchAttrappe(ziel, init = {}) {
    const adresse = new URL(String(ziel));
    if (adresse.origin !== STRIPE_BASIS) return Response.json({});
    const methode = init.method ?? "GET";
    if (methode === "GET" && adresse.pathname === ABO_LISTE) return aboListeLesen();
    if (methode === "GET" && adresse.pathname.startsWith(`${ABO_LISTE}/`))
      return Response.json(laufendesAbo());
    return Response.json(
      { error: { message: `unerwartet ${methode} ${adresse.pathname}` } },
      { status: HTTP_NOT_FOUND },
    );
  }
  return {
    abolesungen,
    ersteLesung,
    zweiteLesung,
    ersteLesungAnhalten,
    weiterlesen: () => weiterlesen(),
    hoechstensGleichzeitig: () => hoechstensGleichzeitig,
    fetchAttrappe,
  };
}

function senden(basis, { methode, pfad, kopf, rumpf }) {
  const ziel = new URL(`${basis}${pfad}`);
  return new Promise((fertig, scheitern) => {
    const anfrage = anfrageMitFrist(
      {
        hostname: ziel.hostname,
        port: ziel.port,
        path: ziel.pathname,
        method: methode,
        headers: kopf,
      },
      (antwort) => {
        const teile = [];
        antwort.on("data", (teil) => teile.push(teil));
        antwort.on("end", () =>
          fertig({
            status: antwort.statusCode,
            kopf: antwort.headers,
            koerper: Buffer.concat(teile).toString("utf8"),
          }),
        );
      },
    );
    anfrage.on("error", scheitern);
    anfrage.end(rumpf);
  });
}

async function melden(basis) {
  const { kopf } = await senden(basis, { methode: "GET", pfad: "/", kopf: {} });
  const zeit = Math.floor(Date.parse(kopf.date) / MS_PER_S);
  const rumpf = JSON.stringify({
    id: `evt_nacheinander_${crypto.randomUUID()}`,
    type: "customer.subscription.updated",
    created: PERIODENBEGINN,
    data: { object: { object: "subscription", id: "sub_nacheinander", customer: STRIPE_KUNDE } },
  });
  const mac = crypto
    .createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS)
    .update(`${zeit}.${rumpf}`)
    .digest("hex");
  return senden(basis, {
    methode: "POST",
    pfad: WEBHOOK_PFAD,
    kopf: {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(rumpf),
      "Stripe-Signature": `t=${zeit},v1=${mac}`,
    },
    rumpf,
  });
}

function runnerAuf(db) {
  return {
    withClient: (arbeit) =>
      arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }),
  };
}

async function kundeAnlegen(db, runner) {
  await db.query(
    `INSERT INTO tenant (id, status, idp_subject, owner_name, first_name, country, timezone, stripe_customer_id)
     VALUES ($1, 'suspended', $2, 'Kunde Nacheinander', 'Kunde', 'DE', 'Europe/Berlin', $3)`,
    [MANDANT, KUNDE_SUB, STRIPE_KUNDE],
  );
  const { tenantId } = await webAuth
    .makeAccounts(runner)
    .upsertOnFirstLogin({ sub: KUNDE_SUB, email: "kunde@nacheinander.invalid" });
  if (tenantId !== MANDANT)
    throw new Error(`Testaufbau: Konto zeigt auf ${tenantId} statt ${MANDANT}`);
}

async function hermesStarten({ store, runner }) {
  const app = express();
  installGlobalMiddleware({ app, config });
  const mitWarteschlange = await stripeKundenWarteschlangeFuer(wireWebLogin);
  const { arbeiteStripeKundenAb } = await mitWarteschlange({
    sendeAlarm: sendBootstrapAlertSms,
    app,
    config,
    store,
    audit: () => {},
    provision: async () => NUMMER_EINGEREIHT,
    createPortalRunner: () => runner,
    stripeWebhookPath: WEBHOOK_PFAD,
    appPath: "/app",
    messaging: () => ({ sendSms: async () => {} }),
  });
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, LOKAL, () => fertig(laufend));
  });
  return {
    basis: `http://${LOKAL}:${server.address().port}`,
    arbeiteStripeKundenAb,
    schliessen: () => new Promise((zu) => server.close(zu)),
  };
}

async function hermesAufGemeinsamerDatenbank() {
  const { speicher, db } = await oeffneFassadeAufTestdatenbank();
  assert.ok(
    speicher.stripeEreignisRegister,
    "Testaufbau: der Speicher wie im Betrieb bringt das Register mit",
  );
  const runner = runnerAuf(db);
  await kundeAnlegen(db, runner);
  return { db, ...(await hermesStarten({ store: speicher, runner })) };
}

const hermes = await hermesAufGemeinsamerDatenbank();
after(() => hermes.schliessen());

async function mitStripe(ablauf) {
  const attrappe = stripeAttrappe();
  const melde = async () => {
    const antwort = await melden(hermes.basis);
    await hermes.arbeiteStripeKundenAb();
    return antwort;
  };
  const echtesFetch = globalThis.fetch;
  globalThis.fetch = attrappe.fetchAttrappe;
  try {
    return await ablauf({ db: hermes.db, attrappe, melde });
  } finally {
    attrappe.weiterlesen();
    globalThis.fetch = echtesFetch;
    await hermes.db.query("DELETE FROM stripe_ereignis_register");
  }
}

const sperreVon = async (db, schluessel) =>
  (
    await db.query("SELECT sperre_inhaber FROM stripe_ereignis_register WHERE schluessel = $1", [
      schluessel,
    ])
  ).rows;

test("eine zweite Stripe-Meldung kommt, während Hermes das Abo desselben Kunden noch liest: Hermes liest es danach noch einmal, nie überlappend", async () => {
  await mitStripe(async ({ attrappe, melde }) => {
    attrappe.ersteLesungAnhalten();
    const erste = melde();
    await attrappe.ersteLesung;
    const zweite = melde();
    await Promise.race([zweite, attrappe.zweiteLesung]);
    assert.equal(attrappe.abolesungen.length, 1, "solange die erste Antwort von Stripe aussteht, liest Hermes kein zweites Mal");

    attrappe.weiterlesen();
    const antworten = await Promise.all([erste, zweite]);
    for (const antwort of antworten) assert.equal(antwort.status, HTTP_OK, antwort.koerper);

    assert.equal(attrappe.abolesungen.length, 2, "das laufende Lesen kennt die zweite Meldung noch nicht");
    assert.equal(
      attrappe.hoechstensGleichzeitig(),
      1,
      "der zweite Abgleich fragt Stripe erst, wenn der erste seine Antwort hat",
    );
  });
});

test("hält eine andere Instanz die Abgleich-Sperre dieses Mandanten, fragt Hermes Stripe erst nach deren Freigabe und wendet die Meldung dann an", async (t) => {
  await mitStripe(async ({ db, attrappe, melde }) => {
    const sperre = await andereInstanzHaeltSperre(t, db, `abgleich:${MANDANT}`);
    const antwort = melde();
    await sperre.bisHermesDaranWartet(antwort);
    assert.equal(
      attrappe.abolesungen.length,
      0,
      "solange die andere Instanz abgleicht, fragt Hermes Stripe nicht",
    );

    await sperre.freigeben();
    const { status, koerper } = await antwort;
    assert.equal(status, HTTP_OK, koerper);
    assert.equal(attrappe.abolesungen.length, 1, "nach der Freigabe gleicht Hermes mit Stripe ab");
    await sperre.beheben();
  });
});

test("die Abgleich-Sperre eines anderen Mandanten hält den Abgleich dieses Mandanten nicht auf", async () => {
  await mitStripe(async ({ db, attrappe, melde }) => {
    await db.query(
      "INSERT INTO stripe_ereignis_register (schluessel, sperre_inhaber, sperre_bis) VALUES ($1, 'andere-instanz', now() + interval '1 hour')",
      [`abgleich:${ANDERER_MANDANT}`],
    );
    const { status, koerper } = await melde();
    assert.equal(status, HTTP_OK, koerper);
    assert.equal(attrappe.abolesungen.length, 1);
  });
});

test("während des Abgleichs hält Hermes die Sperre abgleich:<Mandant> für andere Instanzen in der Datenbank, danach ist sie frei", async () => {
  await mitStripe(async ({ db, attrappe, melde }) => {
    attrappe.ersteLesungAnhalten();
    const antwort = melde();
    await attrappe.ersteLesung;
    const waehrend = await sperreVon(db, `abgleich:${MANDANT}`);
    assert.equal(waehrend.length, 1, "die Sperre ist für andere Instanzen sichtbar");
    assert.ok(
      waehrend[0].sperre_inhaber,
      "die Sperre hat einen Inhaber, solange Hermes mit Stripe abgleicht",
    );

    attrappe.weiterlesen();
    const { status, koerper } = await antwort;
    assert.equal(status, HTTP_OK, koerper);
    assert.equal(
      (await sperreVon(db, `abgleich:${MANDANT}`))[0].sperre_inhaber,
      null,
      "nach dem Abgleich ist die Sperre frei",
    );
  });
});
