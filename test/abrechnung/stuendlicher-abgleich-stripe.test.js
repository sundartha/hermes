import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { test, mock } from "node:test";
import express from "express";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import anfrageMitFrist from "../gemeinsam/anfrage-mit-frist.mjs";
import { STRIPE_ABGLEICH_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS, TELNYX_RESERVIERUNG_SCHLUESSEL, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { PERIODE, PREIS_JE_TARIF, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";
import { nummerEinfuegen } from "../helpers/nummern-in-datenbank.js";
import { kundenreferenz, telnyxMitBestellungen } from "../helpers/telnyx-bestellungen.js";

const [{ config }, { wireWebLogin }, webAuth, { makePgTestStore, warteBis }, { jetztMs }, nummernEingang, speicher, { numberProvisioning }] = await importNachUmgebung(
  {},
  () => import("../../src/config.ts"),
  () => import("../../src/wiring/web-login.js"),
  () => import("../../src/kundenkonto/web-auth.js"),
  () => import("../pg-helpers.js"),
  () => import("../../src/utils/zeitquelle.ts"),
  () => import("../../src/nummern/eingang.ts"),
  () => import("../../src/store.js"),
  () => import("../../src/telephony/registry.ts"),
);
const { nummernFreigabe, runNummernAbgleich } = nummernEingang;
const { fakeBilling, makeConfigOverrides, makeStripeStub } = await import("../helpers.js");
const { OHNE_EL_ZUGANG, withConfigNamespaces } = await import("../config-namespaces-helper.js");

Object.assign(config.billing, {
  stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
  stripeStarterPriceId: PREIS_JE_TARIF.starter,
  stripeBusinessPriceId: PREIS_JE_TARIF.business,
});
Object.assign(config.auth, { sessionSecret: WEB_SITZUNGS_GEHEIMNIS, workosManagementApiKey: "" });
const TELNYX_BASIS = "https://api.telnyx.test";
Object.assign(config.telephony, { telnyxApiKey: TELNYX_RESERVIERUNG_SCHLUESSEL, telnyxApiBase: TELNYX_BASIS });
const { withConfigOverrides } = makeConfigOverrides(config);
const withStripeStub = makeStripeStub(config, STRIPE_ABGLEICH_SCHLUESSEL);

const ZEITGRENZE_MS = 120_000;
const STUNDE_MS = 60 * 60 * 1000;
const STRIPE_BASIS = "https://api.stripe.test";
const WEBHOOK_PFAD = "/webhooks/stripe";
const EREIGNIS_LISTE = "/v1/events";
const ABO_LISTE = "/v1/subscriptions";
const SITZUNGEN_LISTE = "/v1/checkout/sessions";
const LESEFENSTER_S = 2 * 60 * 60;
const MS_PER_S = 1000;
const VOR_ZEHN_MINUTEN_S = 10 * 60;
const HTTP_NICHT_DA = 404;
const HTTP_STRIPE_KAPUTT = 500;
const LOKAL = "127.0.0.1";
const NEU_BESTELLT = "+12025550177";

function stripeAttrappe() {
  const stand = { seiten: [[]], abos: {}, ereignisAbrufe: [], aboAbrufe: [], telnyxFreigaben: [], telnyx: telnyxMitBestellungen({ e164: NEU_BESTELLT }), ereignisseKaputt: false, kaputteKunden: [] };
  stand.fetch = async (url, optionen = {}) => {
    const ziel = new URL(String(url));
    if (ziel.origin === TELNYX_BASIS && (optionen.method ?? "GET").toUpperCase() === "DELETE") {
      stand.telnyxFreigaben.push(ziel.pathname.split("/").pop());
      return Response.json({});
    }
    if (ziel.origin === TELNYX_BASIS) return stand.telnyx.fetchImpl(url, optionen);
    if (ziel.origin !== STRIPE_BASIS) return Response.json({}, { status: HTTP_NICHT_DA });
    if (ziel.pathname === EREIGNIS_LISTE) return ereignisSeite(stand, ziel);
    if (ziel.pathname === SITZUNGEN_LISTE) return Response.json({ object: "list", data: [], has_more: false });
    if (ziel.pathname === ABO_LISTE) return aboSeite(stand, ziel.searchParams.get("customer"));
    return Response.json({}, { status: HTTP_NICHT_DA });
  };
  return stand;
}

function aboSeite(stand, kunde) {
  stand.aboAbrufe.push(kunde);
  if (stand.kaputteKunden.includes(kunde)) return Response.json({ error: { message: "kaputt" } }, { status: HTTP_STRIPE_KAPUTT });
  return Response.json({ object: "list", data: stand.abos[kunde] ?? [], has_more: false });
}

function ereignisSeite(stand, ziel) {
  stand.ereignisAbrufe.push(ziel.searchParams);
  if (stand.ereignisseKaputt) return Response.json({ error: { message: "kaputt" } }, { status: HTTP_STRIPE_KAPUTT });
  const ab = ziel.searchParams.get("starting_after");
  const nummer = ab === null ? 0 : stand.seiten.findIndex((seite) => seite.at(-1)?.id === ab) + 1;
  const seite = stand.seiten[nummer] ?? [];
  return Response.json({ object: "list", data: seite, has_more: nummer < stand.seiten.length - 1 });
}

function ereignis(kunde, typ = "customer.subscription.created") {
  return {
    id: `evt_${crypto.randomUUID()}`,
    object: "event",
    type: typ,
    created: Math.floor(jetztMs() / MS_PER_S) - VOR_ZEHN_MINUTEN_S,
    data: { object: { object: "subscription", id: `sub_${kunde}`, customer: kunde } },
  };
}

async function mandantAnlegen({ store, db, runner }, { tenant, kunde, abo }) {
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'pending', $2)`, [tenant, `sub-${tenant}`]);
  await store.init();
  await store.setTenantStripe(tenant, { customerId: kunde });
  if (abo) await store.setTenantSubscription(tenant, { dauerhaft: true, zustand: "aktiv", planSlug: "starter", subscriptionId: abo });
  const accounts = webAuth.makeAccounts(runner);
  await accounts.upsertOnFirstLogin({ sub: `sub-${tenant}`, email: `${tenant}@abgleich.invalid` });
  if (abo) await accounts.setStatus(tenant, "active");
}

async function hermesStarten(t, pg, { nummern, kaufweg }) {
  const app = express();
  app.use(express.json({ verify: (req, _res, buf) => Object.assign(req, { rawBody: buf }) }));
  const plaene = [];
  const kaeufe = [];
  const laeufe = { beendet: 0, aenderungen: new EventEmitter() };
  const { zeitplaeneAnmelden } = await wireWebLogin({
    sendeAlarm: () => {},
    app,
    config,
    store: pg.store,
    audit: () => {},
    provision: async (tenant) => {
      kaeufe.push(tenant);
      if (kaufweg) return kaufweg.triggerTenantProvisioning(tenant);
      return { ok: true, wert: { reason: "queued" } };
    },
    createPortalRunner: () => pg.runner,
    stripeWebhookPath: WEBHOOK_PFAD,
    appPath: "/app",
    messaging: () => ({ sendSms: async () => {} }),
    zeitplan: { plane: async (name, intervallMs, lauf) => plaene.push({ name, intervallMs, lauf }) },
    anrufAbschluss: {
      abgleichen: async () => {
        laeufe.beendet += 1;
        laeufe.aenderungen.emit("aenderung");
      },
    },
    nummern,
  });
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, LOKAL, () => fertig(laufend));
  });
  t.after(() => new Promise((zu) => server.close(zu)));
  return { plaene, kaeufe, laeufe, zeitplaeneAnmelden, basis: `http://${LOKAL}:${server.address().port}` };
}

async function signiertSenden(basis, meldung) {
  const rumpf = JSON.stringify(meldung);
  const { headers } = await request("GET", `${basis}/`);
  const zeit = Math.floor(Date.parse(headers.date) / MS_PER_S);
  const mac = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  const ziel = new URL(`${basis}${WEBHOOK_PFAD}`);
  const kopf = { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(rumpf), "Stripe-Signature": `t=${zeit},v1=${mac}` };
  return new Promise((fertig, scheitern) => {
    const anfrage = anfrageMitFrist({ hostname: ziel.hostname, port: ziel.port, path: ziel.pathname, method: "POST", headers: kopf }, (antwort) => {
      antwort.resume();
      antwort.on("end", () => fertig({ status: antwort.statusCode }));
    });
    anfrage.on("error", scheitern);
    anfrage.end(rumpf);
  });
}

function telnyxKaufweg(store) {
  const { createQueue, handleProvisionJob, makeProvisioningOrchestrator, resolveProvisionRetry } = nummernEingang;
  return makeProvisioningOrchestrator({
    store,
    config: withConfigNamespaces({
      ...OHNE_EL_ZUGANG,
      paymentEnabled: false,
      provisioningEnabled: true,
      provisioningRedriveMaxAgeMs: STUNDE_MS,
      provisioningCountry: "US",
      forceNumberCountry: "",
      geoEnabled: false,
      maxNumbers: 10,
      maxNumbersPerTenant: 1,
    }),
    queue: withConfigOverrides({ queueBackend: "memory" }, () => createQueue()),
    billing: fakeBilling(),
    metering: { recordNumberMonthMeter: () => {}, recordDueNumberMonthMeters: async () => {} },
    numberProvisioning,
    handleProvisionJob,
    resolveProvisionRetry,
    audit: () => {},
    classifyQueuedProvisioningJobs: speicher.classifyQueuedProvisioningJobs,
  });
}

async function mitHermes(t, { mandanten, nummern, mitTelnyxKauf = false, vorbereiten = async () => {} }, lauf) {
  const stripe = stripeAttrappe();
  const meldungen = [];
  const mitschreiben = (...teile) => meldungen.push(teile.map(String).join(" "));
  const stumm = ["log", "warn", "error"].map((art) => mock.method(console, art, mitschreiben));
  try {
    await withStripeStub(stripe.fetch, async () => {
      const pg = await makePgTestStore();
      for (const mandant of mandanten) await mandantAnlegen(pg, mandant);
      await vorbereiten(pg);
      const kaufweg = mitTelnyxKauf ? telnyxKaufweg(pg.store) : null;
      const hermes = await hermesStarten(t, pg, { nummern, kaufweg });
      await lauf({ ...pg, stripe, hermes, meldungen, kaufweg });
      await pg.store.schreibvorgaengeAbwarten();
    });
  } finally {
    for (const m of stumm) m.mock.restore();
  }
}

async function abgleichPlan(t, { hermes }) {
  await hermes.zeitplaeneAnmelden();
  const plan = hermes.plaene.find((p) => p.name === "abgleich");
  assert.ok(plan, "zeitplaeneAnmelden meldet den stuendlichen Zeitplan abgleich an");
  assert.equal(plan.intervallMs, STUNDE_MS, "der Zeitplan abgleich laeuft jede Stunde");
  await warteBis(t, { quellen: [hermes.laeufe.aenderungen] }, () => hermes.laeufe.beendet >= 1);
  return plan;
}

async function abgleichLaufen(t, umgebung) {
  const plan = await abgleichPlan(t, umgebung);
  umgebung.stripe.ereignisAbrufe.splice(0);
  umgebung.stripe.aboAbrufe.splice(0);
  return () => plan.lauf.lauf();
}

async function mandantStatus(db, tenant) {
  const { rows } = await db.query(`SELECT status FROM tenant WHERE id = $1`, [tenant]);
  return rows[0]?.status;
}

const BEZAHLT = Object.freeze({ tenant: "t_abgleich_bezahlt", kunde: "cus_abgleich_bezahlt" });
const PER_MELDUNG = Object.freeze({ tenant: "t_abgleich_meldung", kunde: "cus_abgleich_meldung" });

test("Stundenabgleich-1: verlorene Meldung bezahlt, nach einem Lauf von abgleich ist der Mandant aktiv wie nach der Meldung an den Webhook", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(t, { mandanten: [BEZAHLT, PER_MELDUNG] }, async (umgebung) => {
    const { store, db, stripe, hermes } = umgebung;
    const lauf = await abgleichLaufen(t, umgebung);
    stripe.abos[BEZAHLT.kunde] = [stripeAbo({ id: `sub_${BEZAHLT.kunde}` })];
    stripe.abos[PER_MELDUNG.kunde] = [stripeAbo({ id: `sub_${PER_MELDUNG.kunde}` })];
    stripe.seiten = [[ereignis(BEZAHLT.kunde, "checkout.session.completed"), ereignis(BEZAHLT.kunde)]];
    await lauf();
    const perMeldung = await signiertSenden(hermes.basis, ereignis(PER_MELDUNG.kunde));
    assert.equal(perMeldung.status, 200);
    await store.schreibvorgaengeAbwarten();

    const abgeglichen = (await store.tenantSubscription(BEZAHLT.tenant));
    assert.equal(abgeglichen.zustand, "aktiv", "der Lauf von abgleich setzt den Kundenzustand aktiv");
    assert.equal(abgeglichen.subscriptionId, `sub_${BEZAHLT.kunde}`, "der Lauf uebernimmt die Abo-Kennung von Stripe");
    assert.deepEqual(hermes.kaeufe.filter((tenant) => tenant === BEZAHLT.tenant), [BEZAHLT.tenant], "der Lauf stoesst die Kaufregel genau einmal an");
    const gemeldet = (await store.tenantSubscription(PER_MELDUNG.tenant));
    assert.deepEqual(
      { ...abgeglichen, subscriptionId: null },
      { ...gemeldet, subscriptionId: null },
      "der Abgleich ergibt denselben Abo-Zustand wie die Meldung an den Webhook",
    );
    assert.equal(await mandantStatus(db, BEZAHLT.tenant), await mandantStatus(db, PER_MELDUNG.tenant));
  });
});

const BEENDET = Object.freeze({ tenant: "t_abgleich_beendet", kunde: "cus_abgleich_beendet", abo: "sub_abgleich_beendet" });

test("Stundenabgleich-2: Ereignis zu einem bei Stripe beendeten Abo, nach einem Lauf ist der Mandant beendet und gesperrt", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(t, { mandanten: [BEENDET] }, async (umgebung) => {
    const { store, db, stripe } = umgebung;
    const lauf = await abgleichLaufen(t, umgebung);
    stripe.abos[BEENDET.kunde] = [stripeAbo({ id: BEENDET.abo, status: "canceled" })];
    stripe.seiten = [[ereignis(BEENDET.kunde, "customer.subscription.deleted")]];
    await lauf();
    await store.schreibvorgaengeAbwarten();
    assert.equal((await store.tenantSubscription(BEENDET.tenant)).zustand, "beendet", "ein beendetes Abo bei Stripe setzt den Kundenzustand beendet");
    assert.equal(await mandantStatus(db, BEENDET.tenant), "suspended", "ein beendetes Abo sperrt das Konto");
  });
});

const ZWEI_SEITEN = Object.freeze({ tenant: "t_abgleich_seiten", kunde: "cus_abgleich_seiten" });
const FREMDER_KUNDE = "cus_ohne_mandant";

test("Stundenabgleich-3: der Lauf liest zwei Stunden zurueck ueber alle Seiten, gleicht je Kunde einmal ab und laesst fremde Kunden aus", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(t, { mandanten: [ZWEI_SEITEN] }, async (umgebung) => {
    const { store, stripe } = umgebung;
    const lauf = await abgleichLaufen(t, umgebung);
    stripe.abos[ZWEI_SEITEN.kunde] = [stripeAbo({ id: `sub_${ZWEI_SEITEN.kunde}` })];
    const ersteSeite = [ereignis(ZWEI_SEITEN.kunde), ereignis(FREMDER_KUNDE)];
    stripe.seiten = [ersteSeite, [ereignis(ZWEI_SEITEN.kunde, "invoice.paid")]];
    const vorherS = Math.floor(jetztMs() / MS_PER_S);
    await lauf();
    const nachherS = Math.floor(jetztMs() / MS_PER_S);

    assert.equal(stripe.ereignisAbrufe.length, 2, "der Lauf liest beide Seiten der Ereignisliste");
    const [erste, zweite] = stripe.ereignisAbrufe;
    const ab = Number(erste.get("created[gte]"));
    assert.ok(ab >= vorherS - LESEFENSTER_S - 1 && ab <= nachherS - LESEFENSTER_S, `created[gte] ist jetzt minus zwei Stunden, war ${ab}`);
    assert.equal(zweite.get("starting_after"), ersteSeite.at(-1).id, "die zweite Seite beginnt nach dem letzten Ereignis der ersten");
    assert.deepEqual(stripe.aboAbrufe, [ZWEI_SEITEN.kunde], "drei Ereignisse, ein Abgleich fuer den bekannten Kunden, keiner fuer den fremden");
    assert.equal((await store.tenantSubscription(ZWEI_SEITEN.tenant)).zustand, "aktiv");
  });
});

const UNGESEHEN = Object.freeze({ tenant: "t_abgleich_kaputt", kunde: "cus_abgleich_kaputt" });

test("Stundenabgleich-4: scheitert die Ereignisliste bei Stripe, aendert der Lauf nichts und meldet [abgleich] stripe", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(t, { mandanten: [UNGESEHEN] }, async (umgebung) => {
    const { store, db, stripe, hermes, meldungen } = umgebung;
    const lauf = await abgleichLaufen(t, umgebung);
    stripe.abos[UNGESEHEN.kunde] = [stripeAbo({ id: `sub_${UNGESEHEN.kunde}` })];
    stripe.seiten = [[ereignis(UNGESEHEN.kunde)]];
    stripe.ereignisseKaputt = true;
    meldungen.length = 0;
    await assert.doesNotReject(lauf(), "ein scheiternder Schritt bricht den Lauf nicht ab");
    assert.ok(meldungen.some((zeile) => zeile.includes("[abgleich] stripe")), `eine Logzeile nennt [abgleich] stripe, Log: ${meldungen.join(" | ")}`);
    assert.deepEqual(stripe.aboAbrufe, [], "ohne Ereignisliste wird kein Abo abgefragt");
    assert.equal((await store.tenantSubscription(UNGESEHEN.tenant)).subscriptionId ?? null, null, "der Mandant bleibt ohne Abo");
    assert.equal(await mandantStatus(db, UNGESEHEN.tenant), "pending");
    assert.deepEqual(hermes.kaeufe, []);
  });
});

const MIT_NUMMER = Object.freeze({ tenant: "t_abgleich_nummer", kunde: "cus_abgleich_nummer", abo: "sub_abgleich_nummer" });
const NUMMER = Object.freeze({ id: "num_abgleich_ende", e164: "+4930555000781", anbieterId: "pnum_abgleich_ende" });

async function nummerDesMandanten({ store, db }) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [MIT_NUMMER.tenant]);
  await db.query(
    `INSERT INTO number (id, tenant_id, e164, provider, status, provider_number_id) VALUES ($1, $2, $3, 'telnyx', 'active', $4)`,
    [NUMMER.id, MIT_NUMMER.tenant, NUMMER.e164, NUMMER.anbieterId],
  );
  await store.init();
}

const freigabeOffen = async (store, tenant) => (await store.tenantsPendingContractEndCleanup()).some((eintrag) => eintrag.id === tenant);

test("Stundenabgleich-5: mit hineingereichter Freigabe gibt der Lauf von abgleich bei einem bei Stripe beendeten Abo die Nummer bei Telnyx frei, danach ist keine Freigabe offen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const nummern = { freigabe: nummernFreigabe, abgleich: runNummernAbgleich };
  await mitHermes(t, { mandanten: [MIT_NUMMER], nummern, vorbereiten: nummerDesMandanten }, async (umgebung) => {
    const { store, stripe } = umgebung;
    const lauf = await abgleichLaufen(t, umgebung);
    stripe.abos[MIT_NUMMER.kunde] = [stripeAbo({ id: MIT_NUMMER.abo, status: "canceled" })];
    stripe.seiten = [[ereignis(MIT_NUMMER.kunde, "customer.subscription.deleted")]];
    await lauf();
    await store.schreibvorgaengeAbwarten();
    assert.equal((await store.tenantSubscription(MIT_NUMMER.tenant)).zustand, "beendet", "ein beendetes Abo bei Stripe setzt den Kundenzustand beendet");
    assert.deepEqual(stripe.telnyxFreigaben, [NUMMER.anbieterId], "der stuendliche Abgleich gibt die Nummer des beendeten Vertrags bei Telnyx frei");
    assert.equal(await freigabeOffen(store, MIT_NUMMER.tenant), false, "nach gelungener Freigabe ist numberReleasePending: false");
  });
});

test("Stundenabgleich-6: ohne hineingereichte Freigabe gibt der Lauf von abgleich keine Nummer frei, die Freigabe bleibt offen und eine Warnung nennt [contract-end] … Freigabe offen", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(t, { mandanten: [MIT_NUMMER], vorbereiten: nummerDesMandanten }, async (umgebung) => {
    const { store, stripe, meldungen } = umgebung;
    const lauf = await abgleichLaufen(t, umgebung);
    stripe.abos[MIT_NUMMER.kunde] = [stripeAbo({ id: MIT_NUMMER.abo, status: "canceled" })];
    stripe.seiten = [[ereignis(MIT_NUMMER.kunde, "customer.subscription.deleted")]];
    meldungen.length = 0;
    await lauf();
    await store.schreibvorgaengeAbwarten();
    assert.deepEqual(stripe.telnyxFreigaben, [], "ohne hineingereichte Freigabe geht keine Freigabe an Telnyx");
    assert.equal(await freigabeOffen(store, MIT_NUMMER.tenant), true, "ohne hineingereichte Freigabe bleibt numberReleasePending: true");
    assert.ok(meldungen.some((zeile) => zeile.includes("[contract-end]") && zeile.includes("Freigabe offen")), `eine Warnung nennt [contract-end] … Freigabe offen, Log: ${meldungen.join(" | ")}`);
  });
});

const ABO_ZUSTAND_SQL = "SELECT abo_zustand FROM tenant WHERE id = $1";
const KUNDENNUMMER_SETZEN_SQL = "UPDATE tenant SET stripe_customer_id = $2 WHERE id = $1";

async function aboZustand(db, tenant) {
  const { rows } = await db.query(ABO_ZUSTAND_SQL, [tenant]);
  return rows[0]?.abo_zustand ?? null;
}

const VON_ANDERER_INSTANZ = Object.freeze({ tenant: "t_abgleich_andere_instanz", kunde: "cus_abgleich_andere_instanz" });

test("Stundenabgleich-7: der Lauf gleicht einen Kunden ab, dessen Kundennummer eine andere Instanz nach dem Start gesetzt hat", { timeout: ZEITGRENZE_MS }, async (t) => {
  const vorbereiten = ({ db }) => db.query(KUNDENNUMMER_SETZEN_SQL, [VON_ANDERER_INSTANZ.tenant, VON_ANDERER_INSTANZ.kunde]);
  await mitHermes(t, { mandanten: [{ tenant: VON_ANDERER_INSTANZ.tenant }], vorbereiten }, async (umgebung) => {
    const { db, stripe } = umgebung;
    const lauf = await abgleichLaufen(t, umgebung);
    stripe.abos[VON_ANDERER_INSTANZ.kunde] = [stripeAbo({ id: `sub_${VON_ANDERER_INSTANZ.kunde}` })];
    stripe.seiten = [[ereignis(VON_ANDERER_INSTANZ.kunde)]];
    await lauf();
    assert.deepEqual(stripe.aboAbrufe, [VON_ANDERER_INSTANZ.kunde], "der Lauf fragt die Abos des Kunden bei Stripe ab");
    assert.equal(await aboZustand(db, VON_ANDERER_INSTANZ.tenant), "aktiv");
  });
});

const DOPPELT_KUNDE = "cus_abgleich_doppelt";
const DOPPELT = Object.freeze([{ tenant: "t_abgleich_doppelt_1" }, { tenant: "t_abgleich_doppelt_2" }]);
const DANEBEN = Object.freeze({ tenant: "t_abgleich_daneben", kunde: "cus_abgleich_daneben" });

test("Stundenabgleich-8: hat eine Kundennummer zwei Kunden, meldet der Lauf den Fehler und gleicht die übrigen Kunden trotzdem ab", { timeout: ZEITGRENZE_MS }, async (t) => {
  const vorbereiten = async ({ db }) => {
    for (const { tenant } of DOPPELT) await db.query(KUNDENNUMMER_SETZEN_SQL, [tenant, DOPPELT_KUNDE]);
  };
  await mitHermes(t, { mandanten: [...DOPPELT, DANEBEN], vorbereiten }, async (umgebung) => {
    const { db, stripe, meldungen } = umgebung;
    const lauf = await abgleichLaufen(t, umgebung);
    stripe.abos[DOPPELT_KUNDE] = [stripeAbo({ id: `sub_${DOPPELT_KUNDE}` })];
    stripe.abos[DANEBEN.kunde] = [stripeAbo({ id: `sub_${DANEBEN.kunde}` })];
    stripe.seiten = [[ereignis(DOPPELT_KUNDE), ereignis(DANEBEN.kunde)]];
    meldungen.length = 0;
    await lauf();
    assert.ok(
      meldungen.some((zeile) => zeile.includes("[abgleich] stripe Abgleich fehlgeschlagen") && zeile.includes("Kundennummer mehrfach")),
      `eine Logzeile nennt den fehlgeschlagenen Abgleich der doppelten Kundennummer, Log: ${meldungen.join(" | ")}`,
    );
    for (const { tenant } of DOPPELT) assert.equal(await aboZustand(db, tenant), null, `${tenant} bleibt unverändert`);
    assert.equal(await aboZustand(db, DANEBEN.tenant), "aktiv", "der andere Kunde wird trotzdem abgeglichen");
  });
});

const BESTAND_SQL = `INSERT INTO tenant (id, idp_subject, status, abo_zustand, stripe_customer_id, stripe_subscription_id, stripe_plan_slug, suspended_at, kyc_level, country)
  VALUES ($1, $1, $2, $3, $4, $5, $6, $7, 'none', 'US')`;
const KUNDENSTAND_SQL = `SELECT status, abo_zustand, stripe_subscription_id, stripe_plan_slug, stripe_current_period_start, stripe_current_period_end, kyc_level, suspended_at
  FROM tenant WHERE id = $1`;
const NUMMERN_SQL = "SELECT id, e164, status FROM number WHERE tenant_id = $1 ORDER BY id";
const GESPERRT_SEIT = "2026-08-20T10:00:00.000Z";

const bestandskunde = (name, angaben = {}) =>
  Object.freeze({ tenant: `t_bestand_${name}`, kunde: `cus_bestand_${name}`, abo: `sub_bestand_${name}`, status: "active", zustand: null, plan: null, gesperrtSeit: null, ...angaben });

const UMZUSTELLEN = bestandskunde("umzustellen");

const bestandAnlegen = (kunden, nummern = []) => async ({ store, db }) => {
  for (const { tenant, status, zustand, kunde, abo, plan, gesperrtSeit } of kunden) {
    await db.query(BESTAND_SQL, [tenant, status, zustand, kunde, abo, plan, gesperrtSeit]);
  }
  for (const nummer of nummern) await nummerEinfuegen(db, nummer);
  await store.init();
};

async function kundenstand(db, { tenant }) {
  const { rows } = await db.query(KUNDENSTAND_SQL, [tenant]);
  return { ...rows[0] };
}

async function nummernVon(db, { tenant }) {
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [tenant]);
  return (await db.query(NUMMERN_SQL, [tenant])).rows.map((zeile) => ({ ...zeile }));
}

const nummerFuer = ({ tenant }, stelle) => ({ id: `num_${tenant}`, tenantId: tenant, e164: `+493055500080${stelle}`, providerNumberId: `pn_${tenant}` });

const nenntMandant = (meldungen, grund, { tenant }) => meldungen.some((zeile) => zeile.includes(grund) && zeile.includes(`tenant=${tenant}`));

async function wirdUmgestellt(db, kunde = UMZUSTELLEN) {
  const { status, abo_zustand: zustand } = await kundenstand(db, kunde);
  assert.deepEqual({ status, zustand }, { status: "active", zustand: "aktiv" }, `der Lauf stellt den Bestandskunden ${kunde.tenant} ohne neues Stripe-Ereignis auf aktiv um`);
}

const OHNE_ABO_KENNUNG = bestandskunde("ohne_abo_kennung", { abo: null });

test("Stundenabgleich-9: ein freigeschalteter Bestandskunde ohne Abo-Zustand bekommt ohne neues Stripe-Ereignis Zustand, Tarif und Zeitraum von Stripe, mit und ohne gespeicherte Abo-Kennung", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(t, { mandanten: [], vorbereiten: bestandAnlegen([UMZUSTELLEN, OHNE_ABO_KENNUNG]) }, async (umgebung) => {
    const { db, stripe } = umgebung;
    const lauf = await abgleichLaufen(t, umgebung);
    for (const { kunde } of [UMZUSTELLEN, OHNE_ABO_KENNUNG]) stripe.abos[kunde] = [stripeAbo({ id: kunde.replace("cus_", "sub_"), tarif: "business" })];
    await lauf();
    for (const kunde of [UMZUSTELLEN, OHNE_ABO_KENNUNG]) {
      await wirdUmgestellt(db, kunde);
      const stand = await kundenstand(db, kunde);
      assert.equal(stand.stripe_plan_slug, "business", "der Tarif kommt vom Preis des Abos bei Stripe");
      assert.equal(stand.stripe_subscription_id, kunde.kunde.replace("cus_", "sub_"), "die Abo-Kennung kommt von Stripe");
      assert.deepEqual(
        [Number(stand.stripe_current_period_start), Number(stand.stripe_current_period_end)],
        [PERIODE.beginn, PERIODE.ende],
        "der Abrechnungszeitraum kommt von Stripe",
      );
    }
  });
});

const HAT_NUMMER = bestandskunde("hat_nummer");
const OHNE_NUMMER = bestandskunde("ohne_nummer");

test("Stundenabgleich-10: beim Umstellen behält ein Bestandskunde seine Nummer ohne neue Bestellung, einer ohne Nummer bekommt bei Telnyx genau eine", { timeout: ZEITGRENZE_MS }, async (t) => {
  const vorhanden = nummerFuer(HAT_NUMMER, 1);
  const vorbereiten = bestandAnlegen([HAT_NUMMER, OHNE_NUMMER], [vorhanden]);
  await mitHermes(t, { mandanten: [], mitTelnyxKauf: true, vorbereiten }, async (umgebung) => {
    const { store, db, stripe, kaufweg } = umgebung;
    const lauf = await abgleichLaufen(t, umgebung);
    for (const { kunde, abo } of [HAT_NUMMER, OHNE_NUMMER]) stripe.abos[kunde] = [stripeAbo({ id: abo })];
    for (let nr = 0; nr < 2; nr += 1) {
      await lauf();
      await kaufweg.runProvisioningDrainExclusive();
      await store.schreibvorgaengeAbwarten();
    }
    await wirdUmgestellt(db, HAT_NUMMER);
    await wirdUmgestellt(db, OHNE_NUMMER);
    assert.deepEqual(await nummernVon(db, HAT_NUMMER), [{ id: vorhanden.id, e164: vorhanden.e164, status: "active" }], "die vorhandene Nummer bleibt die einzige");
    const gekauft = await nummernVon(db, OHNE_NUMMER);
    assert.deepEqual(gekauft.map(({ e164, status }) => ({ e164, status })), [{ e164: NEU_BESTELLT, status: "active" }], "der Kunde ohne Nummer hat danach eine");
    assert.deepEqual(
      stripe.telnyx.bestellungen.map(({ koerper }) => koerper.customer_reference),
      [kundenreferenz(gekauft[0].id)],
      "bei Telnyx geht genau eine Bestellung ein, die für den Kunden ohne Nummer",
    );
    assert.deepEqual(stripe.telnyxFreigaben, [], "keine Nummer wird freigegeben");
  });
});

const HAT_BEZAHLT = bestandskunde("hat_bezahlt", { zustand: "zahlung_offen" });
const ZAHLT_NICHT = bestandskunde("zahlt_nicht", { zustand: "zahlung_offen" });

test("Stundenabgleich-11: ein Kunde mit offener Zahlung wird ohne neues Stripe-Ereignis aktiv, sobald Stripe das Abo als bezahlt führt, und bleibt sonst bei offener Zahlung", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(t, { mandanten: [], vorbereiten: bestandAnlegen([ZAHLT_NICHT, HAT_BEZAHLT]) }, async (umgebung) => {
    const { db, stripe } = umgebung;
    const lauf = await abgleichLaufen(t, umgebung);
    stripe.abos[HAT_BEZAHLT.kunde] = [stripeAbo({ id: HAT_BEZAHLT.abo })];
    stripe.abos[ZAHLT_NICHT.kunde] = [stripeAbo({ id: ZAHLT_NICHT.abo, status: "past_due" })];
    await lauf();
    await wirdUmgestellt(db, HAT_BEZAHLT);
    assert.equal((await kundenstand(db, ZAHLT_NICHT)).abo_zustand, "zahlung_offen", "bei past_due bleibt die Zahlung offen");
  });
});

const GESPERRT = bestandskunde("gesperrt", { status: "suspended", gesperrtSeit: GESPERRT_SEIT });
const GESCHLOSSEN = bestandskunde("geschlossen", { status: "closed", gesperrtSeit: GESPERRT_SEIT });
const GESPERRT_ZAHLUNG_OFFEN = bestandskunde("gesperrt_offen", { status: "suspended", zustand: "zahlung_offen" });

test("Stundenabgleich-12: der Lauf schaltet gesperrte und geschlossene Konten nicht von sich aus frei, auch wenn Stripe ihr Abo als aktiv führt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const unberuehrt = [GESPERRT, GESCHLOSSEN, GESPERRT_ZAHLUNG_OFFEN];
  await mitHermes(t, { mandanten: [], vorbereiten: bestandAnlegen([...unberuehrt, UMZUSTELLEN]) }, async (umgebung) => {
    const { db, stripe, hermes } = umgebung;
    const vorher = await Promise.all(unberuehrt.map((kunde) => kundenstand(db, kunde)));
    const lauf = await abgleichLaufen(t, umgebung);
    for (const { kunde, abo } of [...unberuehrt, UMZUSTELLEN]) stripe.abos[kunde] = [stripeAbo({ id: abo })];
    await lauf();
    await wirdUmgestellt(db);
    assert.deepEqual(await Promise.all(unberuehrt.map((kunde) => kundenstand(db, kunde))), vorher, "Status, Sperre, KYC-Stufe und Abo bleiben unverändert");
    assert.deepEqual(stripe.aboAbrufe, [UMZUSTELLEN.kunde], "Stripe wird nur nach dem freigeschalteten Kunden gefragt");
    assert.deepEqual(hermes.kaeufe, [UMZUSTELLEN.tenant], "nur für den freigeschalteten Kunden wird ein Nummernkauf angestoßen");
  });
});

const GEKUENDIGT = bestandskunde("gekuendigt");
const GEKUENDIGT_OHNE_KENNUNG = bestandskunde("gekuendigt_ohne_kennung", { abo: null });

test("Stundenabgleich-13: ist das bekannte Abo eines Bestandskunden bei Stripe beendet, endet der Vertrag samt Nummer; ohne gespeicherte Abo-Kennung bleibt alles und das Log nennt den Kunden", { timeout: ZEITGRENZE_MS }, async (t) => {
  const kunden = [GEKUENDIGT, GEKUENDIGT_OHNE_KENNUNG];
  const [endet, bleibt] = kunden.map(nummerFuer);
  const nummern = { freigabe: nummernFreigabe, abgleich: runNummernAbgleich };
  await mitHermes(t, { mandanten: [], nummern, vorbereiten: bestandAnlegen([...kunden, UMZUSTELLEN], [endet, bleibt]) }, async (umgebung) => {
    const { store, db, stripe, meldungen } = umgebung;
    const vorher = await kundenstand(db, GEKUENDIGT_OHNE_KENNUNG);
    const lauf = await abgleichLaufen(t, umgebung);
    for (const { kunde } of kunden) stripe.abos[kunde] = [stripeAbo({ id: GEKUENDIGT.abo, status: "canceled" })];
    stripe.abos[UMZUSTELLEN.kunde] = [stripeAbo({ id: UMZUSTELLEN.abo })];
    meldungen.length = 0;
    await lauf();
    await store.schreibvorgaengeAbwarten();
    await wirdUmgestellt(db);
    const { status, abo_zustand: zustand } = await kundenstand(db, GEKUENDIGT);
    assert.deepEqual({ status, zustand }, { status: "suspended", zustand: "beendet" }, "das beendete Abo beendet den Vertrag und sperrt das Konto");
    assert.deepEqual(stripe.telnyxFreigaben, [endet.providerNumberId], "bei Telnyx wird nur die Nummer des beendeten Vertrags freigegeben");
    assert.deepEqual(await kundenstand(db, GEKUENDIGT_OHNE_KENNUNG), vorher, "ohne bekannte Abo-Kennung bleiben Status und Zustand");
    assert.deepEqual(await nummernVon(db, GEKUENDIGT_OHNE_KENNUNG), [{ id: bleibt.id, e164: bleibt.e164, status: "active" }], "ohne bekannte Abo-Kennung bleibt die Nummer");
    assert.ok(nenntMandant(meldungen, "weiss_nicht", GEKUENDIGT_OHNE_KENNUNG), `das Log nennt den ungeklärten Kunden, Log: ${meldungen.join(" | ")}`);
  });
});

const FREMDER_PREIS = bestandskunde("fremder_preis", { plan: "starter" });
const ZWEI_ABOS = bestandskunde("zwei_abos", { plan: "starter" });

test("Stundenabgleich-14: bei unbekanntem Preis oder zwei laufenden Abos behält ein Bestandskunde Zustand, Tarif und Nummer, und das Log nennt ihn", { timeout: ZEITGRENZE_MS }, async (t) => {
  const kunden = [FREMDER_PREIS, ZWEI_ABOS];
  await mitHermes(t, { mandanten: [], vorbereiten: bestandAnlegen([...kunden, UMZUSTELLEN], kunden.map(nummerFuer)) }, async (umgebung) => {
    const { db, stripe, meldungen } = umgebung;
    const stand = () => Promise.all(kunden.map(async (kunde) => ({ kunde: await kundenstand(db, kunde), nummern: await nummernVon(db, kunde) })));
    const vorher = await stand();
    const lauf = await abgleichLaufen(t, umgebung);
    stripe.abos[FREMDER_PREIS.kunde] = [stripeAbo({ id: FREMDER_PREIS.abo, preis: "price_unbekannt" })];
    stripe.abos[ZWEI_ABOS.kunde] = [stripeAbo({ id: ZWEI_ABOS.abo, tarif: "business" }), stripeAbo({ id: "sub_bestand_zweites", tarif: "business" })];
    stripe.abos[UMZUSTELLEN.kunde] = [stripeAbo({ id: UMZUSTELLEN.abo })];
    meldungen.length = 0;
    await lauf();
    await wirdUmgestellt(db);
    assert.deepEqual(await stand(), vorher, "Zustand, Tarif und Nummer bleiben, bis ein Mensch den Fall klärt");
    assert.ok(nenntMandant(meldungen, "weiss_nicht", FREMDER_PREIS), `das Log nennt den Kunden mit unbekanntem Preis, Log: ${meldungen.join(" | ")}`);
    assert.ok(nenntMandant(meldungen, "zwei_laufende", ZWEI_ABOS), `das Log nennt den Kunden mit zwei Abos, Log: ${meldungen.join(" | ")}`);
  });
});

const GETEILTE_KUNDENNUMMER = [bestandskunde("geteilt_1", { kunde: "cus_bestand_geteilt" }), bestandskunde("geteilt_2", { kunde: "cus_bestand_geteilt" })];

test("Stundenabgleich-15: teilen sich zwei Bestandskunden eine Stripe-Kundennummer, bleiben beide unverändert und das Log meldet es", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(t, { mandanten: [], vorbereiten: bestandAnlegen([...GETEILTE_KUNDENNUMMER, UMZUSTELLEN]) }, async (umgebung) => {
    const { db, stripe, meldungen } = umgebung;
    const stand = () => Promise.all(GETEILTE_KUNDENNUMMER.map((kunde) => kundenstand(db, kunde)));
    const vorher = await stand();
    const lauf = await abgleichLaufen(t, umgebung);
    for (const { kunde, abo } of [...GETEILTE_KUNDENNUMMER, UMZUSTELLEN]) stripe.abos[kunde] = [stripeAbo({ id: abo })];
    meldungen.length = 0;
    await lauf();
    await wirdUmgestellt(db);
    assert.deepEqual(await stand(), vorher, "keiner der beiden wird auf das Abo des anderen freigeschaltet");
    assert.equal(meldungen.filter((zeile) => zeile.includes("Kundennummer mehrfach")).length, 1, `das Log meldet die geteilte Kundennummer einmal, Log: ${meldungen.join(" | ")}`);
  });
});

const SCHON_AKTIV = bestandskunde("schon_aktiv", { zustand: "aktiv", plan: "starter" });
const SCHON_BEENDET = bestandskunde("schon_beendet", { zustand: "beendet" });
const OHNE_KUNDENNUMMER = bestandskunde("ohne_kundennummer", { kunde: null, abo: null });

test("Stundenabgleich-16: der Lauf fragt Stripe nur nach Bestandskunden mit offenem Zustand, nicht nach aktiven oder beendeten und nach umgestellten kein zweites Mal", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(t, { mandanten: [], vorbereiten: bestandAnlegen([SCHON_AKTIV, SCHON_BEENDET, OHNE_KUNDENNUMMER, UMZUSTELLEN]) }, async (umgebung) => {
    const { db, stripe } = umgebung;
    const lauf = await abgleichLaufen(t, umgebung);
    stripe.abos[UMZUSTELLEN.kunde] = [stripeAbo({ id: UMZUSTELLEN.abo })];
    await lauf();
    await lauf();
    await wirdUmgestellt(db);
    assert.deepEqual(stripe.aboAbrufe, [UMZUSTELLEN.kunde], "zwei Läufe, eine Abfrage für den umzustellenden Kunden");
  });
});

const STRIPE_SCHEITERT = bestandskunde("stripe_scheitert");
const NACH_DEM_FEHLER = bestandskunde("nach_dem_fehler");

test("Stundenabgleich-17: scheitern die Ereignisliste und die Abfrage eines Bestandskunden bei Stripe, stellt der Lauf die übrigen trotzdem um", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(t, { mandanten: [], vorbereiten: bestandAnlegen([UMZUSTELLEN, STRIPE_SCHEITERT, ...GETEILTE_KUNDENNUMMER, NACH_DEM_FEHLER]) }, async (umgebung) => {
    const { db, stripe, meldungen } = umgebung;
    const lauf = await abgleichLaufen(t, umgebung);
    for (const { kunde, abo } of [UMZUSTELLEN, NACH_DEM_FEHLER]) stripe.abos[kunde] = [stripeAbo({ id: abo })];
    stripe.ereignisseKaputt = true;
    stripe.kaputteKunden = [STRIPE_SCHEITERT.kunde];
    meldungen.length = 0;
    await lauf();
    await wirdUmgestellt(db, UMZUSTELLEN);
    await wirdUmgestellt(db, NACH_DEM_FEHLER);
    assert.equal((await kundenstand(db, STRIPE_SCHEITERT)).abo_zustand, null, "ohne Antwort von Stripe bleibt der Zustand leer");
    assert.ok(nenntMandant(meldungen, "Stripe nicht erreichbar", STRIPE_SCHEITERT), `das Log nennt den gescheiterten Kunden, Log: ${meldungen.join(" | ")}`);
  });
});
