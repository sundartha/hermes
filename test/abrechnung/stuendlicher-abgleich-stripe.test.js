import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { test, mock } from "node:test";
import express from "express";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";
import request from "../gemeinsam/testserver-anfrage.mjs";
import anfrageMitFrist from "../gemeinsam/anfrage-mit-frist.mjs";
import { STRIPE_ABGLEICH_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS, TELNYX_RESERVIERUNG_SCHLUESSEL, WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { PREIS_JE_TARIF, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";

const [{ config }, { wireWebLogin }, webAuth, { makePgTestStore, warteBis }, { jetztMs }, { nummernFreigabe, runNummernAbgleich }] = await importNachUmgebung(
  {},
  () => import("../../src/config.ts"),
  () => import("../../src/wiring/web-login.js"),
  () => import("../../src/web-auth.js"),
  () => import("../pg-helpers.js"),
  () => import("../../src/utils/zeitquelle.ts"),
  () => import("../../src/nummern/eingang.ts"),
);
const { makeStripeStub } = await import("../helpers.js");

Object.assign(config.billing, {
  stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
  stripeStarterPriceId: PREIS_JE_TARIF.starter,
  stripeBusinessPriceId: PREIS_JE_TARIF.business,
});
Object.assign(config.auth, { sessionSecret: WEB_SITZUNGS_GEHEIMNIS, workosManagementApiKey: "" });
const TELNYX_BASIS = "https://api.telnyx.test";
Object.assign(config.telephony, { telnyxApiKey: TELNYX_RESERVIERUNG_SCHLUESSEL, telnyxApiBase: TELNYX_BASIS });
const withStripeStub = makeStripeStub(config, STRIPE_ABGLEICH_SCHLUESSEL);

const ZEITGRENZE_MS = 120_000;
const STUNDE_MS = 60 * 60 * 1000;
const STRIPE_BASIS = "https://api.stripe.test";
const WEBHOOK_PFAD = "/webhooks/stripe";
const EREIGNIS_LISTE = "/v1/events";
const ABO_LISTE = "/v1/subscriptions";
const LESEFENSTER_S = 2 * 60 * 60;
const MS_PER_S = 1000;
const VOR_ZEHN_MINUTEN_S = 10 * 60;
const HTTP_NICHT_DA = 404;
const HTTP_STRIPE_KAPUTT = 500;
const LOKAL = "127.0.0.1";

function stripeAttrappe() {
  const stand = { seiten: [[]], abos: {}, ereignisAbrufe: [], aboAbrufe: [], telnyxFreigaben: [], ereignisseKaputt: false, aenderungen: new EventEmitter() };
  stand.fetch = async (url, optionen = {}) => {
    const ziel = new URL(String(url));
    if (ziel.origin === TELNYX_BASIS && (optionen.method ?? "GET").toUpperCase() === "DELETE") {
      stand.telnyxFreigaben.push(ziel.pathname.split("/").pop());
      return Response.json({});
    }
    if (ziel.origin !== STRIPE_BASIS) return Response.json({}, { status: HTTP_NICHT_DA });
    if (ziel.pathname === EREIGNIS_LISTE) return ereignisSeite(stand, ziel);
    if (ziel.pathname === ABO_LISTE) {
      const kunde = ziel.searchParams.get("customer");
      stand.aboAbrufe.push(kunde);
      return Response.json({ object: "list", data: stand.abos[kunde] ?? [], has_more: false });
    }
    return Response.json({}, { status: HTTP_NICHT_DA });
  };
  return stand;
}

function ereignisSeite(stand, ziel) {
  stand.ereignisAbrufe.push(ziel.searchParams);
  stand.aenderungen.emit("aenderung");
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

async function hermesStarten(t, pg, nummern) {
  const app = express();
  app.use(express.json({ verify: (req, _res, buf) => Object.assign(req, { rawBody: buf }) }));
  const plaene = [];
  const kaeufe = [];
  const { zeitplaeneAnmelden } = await wireWebLogin({
    sendeAlarm: () => {},
    app,
    config,
    store: pg.store,
    audit: () => {},
    provision: async (tenant) => {
      kaeufe.push(tenant);
      return { ok: true, wert: { reason: "queued" } };
    },
    createPortalRunner: () => pg.runner,
    stripeWebhookPath: WEBHOOK_PFAD,
    appPath: "/app",
    messaging: () => ({ sendSms: async () => {} }),
    zeitplan: { plane: async (name, intervallMs, lauf) => plaene.push({ name, intervallMs, lauf }) },
    nummern,
  });
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, LOKAL, () => fertig(laufend));
  });
  t.after(() => new Promise((zu) => server.close(zu)));
  return { plaene, kaeufe, zeitplaeneAnmelden, basis: `http://${LOKAL}:${server.address().port}` };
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

async function mitHermes(t, { mandanten, nummern, vorbereiten = async () => {} }, lauf) {
  const stripe = stripeAttrappe();
  const meldungen = [];
  const mitschreiben = (...teile) => meldungen.push(teile.map(String).join(" "));
  const stumm = ["log", "warn", "error"].map((art) => mock.method(console, art, mitschreiben));
  try {
    await withStripeStub(stripe.fetch, async () => {
      const pg = await makePgTestStore();
      for (const mandant of mandanten) await mandantAnlegen(pg, mandant);
      await vorbereiten(pg);
      const hermes = await hermesStarten(t, pg, nummern);
      await lauf({ ...pg, stripe, hermes, meldungen });
      await pg.store.drainFlushes();
    });
  } finally {
    for (const m of stumm) m.mock.restore();
  }
}

async function abgleichPlan(t, { hermes, stripe }) {
  await hermes.zeitplaeneAnmelden();
  const plan = hermes.plaene.find((p) => p.name === "abgleich");
  assert.ok(plan, "zeitplaeneAnmelden meldet den stuendlichen Zeitplan abgleich an");
  assert.equal(plan.intervallMs, STUNDE_MS, "der Zeitplan abgleich laeuft jede Stunde");
  await warteBis(t, { quellen: [stripe.aenderungen] }, () => stripe.ereignisAbrufe.length >= 1);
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
    await store.drainFlushes();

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
    await store.drainFlushes();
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
    await store.drainFlushes();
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
    await store.drainFlushes();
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
