import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { importNachKonfiguration } from "../gemeinsam/umgebung-import.js";
import anfrageMitFrist from "../gemeinsam/anfrage-mit-frist.mjs";
import {
  ELEVENLABS_ABGLEICH_SCHLUESSEL,
  STRIPE_ABGLEICH_SCHLUESSEL,
  STRIPE_ROUTEN_GEHEIMNIS,
  TELNYX_RESERVIERUNG_SCHLUESSEL,
  WEB_SITZUNGS_GEHEIMNIS,
} from "../gemeinsam/erfundene-geheimnisse.js";
import { PERIODE, PREIS_JE_TARIF, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";
import { stripeKundenWarteschlange } from "../gemeinsam/stripe-kunden-warteschlange.js";
import { kundeKommtVomTestSelbst } from "../helpers/mandant-aufloesen.js";

const TEMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "zeitplan-app-nummern-"));
const TELNYX_BASIS = "https://api.telnyx.test";
const STRIPE_BASIS = "https://api.stripe.test";
const ELEVENLABS_BASIS = "https://api.elevenlabs.test";
const EIGENE_VERBINDUNG = "conn_zeitplan_app";
const KUNDE_SUB = "zeitplan_app_nummern";
const KUNDE = `t_${KUNDE_SUB}`;
const KUNDE_MAIL = "kunde@zeitplan-app-nummern.invalid";
const STRIPE_KUNDE = "cus_zeitplan_app_nummern";
const ABO = "sub_zeitplan_app_nummern";
const NUMMER_ID = "num_zeitplan_app";
const FEHLGESCHLAGENE_NUMMER_ID = "num_zeitplan_app_fehlgeschlagen";
const ANBIETER_NUMMER_ID = "pnum_zeitplan_app";
const REGISTRIERUNG_ID = "phnum_zeitplan_app";
const REGISTRIERUNG_LOESCHEN = `DELETE /v1/convai/phone-numbers/${REGISTRIERUNG_ID}`;
const NUMMER = "+4930555000881";
const VERTRAGSENDE_LAUF = "contract-end";
const NUMMERN_ABGLEICH_LAUF = "abgleich-nummern";
const STUENDLICHER_ABGLEICH_LAUF = "abgleich";
const STUNDE_MS = 60 * 60 * 1000;
const STRIPE_MELDUNG_PFAD = "/webhooks/stripe";
const RUECKWEG_PFAD = "/api/self-service/billing/return?session_id=cs_zeitplan_app_nummern&plan=starter";
const LOKAL = "http://127.0.0.1:";
const TAG_MS = 24 * 60 * 60 * 1000;
const MS_PER_S = 1000;
const SITZUNG_DAUER_S = 3600;
const HTTP_OK = 200;
const HTTP_NICHT_GEFUNDEN = 404;

const [{ config }, { buildApp }, { makePgTestStore }, webAuth, { mitTexterzeugung }, { mitAbrechnungsverfolgung }, { makeMemoryQueue }] = await importNachKonfiguration(
  { DATA_DIR: TEMP_DATA_DIR },
  {
    auth: { sessionSecret: WEB_SITZUNGS_GEHEIMNIS },
    tenancy: { multiTenant: true, selfServiceEnabled: true },
    server: { webDistDir: path.join(TEMP_DATA_DIR, "web-dist"), publicUrl: "https://zeitplan.test" },
    telephony: { telnyxApiKey: TELNYX_RESERVIERUNG_SCHLUESSEL, telnyxApiBase: TELNYX_BASIS, telnyxConnectionId: EIGENE_VERBINDUNG },
    billing: {
      stripeSecretKey: STRIPE_ABGLEICH_SCHLUESSEL,
      stripeApiBase: STRIPE_BASIS,
      stripeWebhookSecret: STRIPE_ROUTEN_GEHEIMNIS,
      stripeStarterPriceId: PREIS_JE_TARIF.starter,
      stripeBusinessPriceId: PREIS_JE_TARIF.business,
    },
  },
  () => import("../../src/config.ts"),
  () => import("../../src/app.js"),
  () => import("../pg-helpers.js"),
  () => import("../../src/kundenkonto/web-auth.js"),
  () => import("../helpers/texterzeugung.js"),
  () => import("../helpers/abrechnungsverfolgung.js"),
  () => import("../../src/nummern/eingang.ts"),
);

config.voice.elevenLabsOutbound = {
  ...config.voice.elevenLabsOutbound,
  apiBase: ELEVENLABS_BASIS,
  apiKey: ELEVENLABS_ABGLEICH_SCHLUESSEL,
  agentId: "agent_zeitplan_app",
};

after(() => fs.rmSync(TEMP_DATA_DIR, { recursive: true, force: true }));

const noop = () => {};
const asyncNoop = async () => {};

function anbieterAttrappe() {
  const stand = { freigaben: [], elevenlabs: [], listenAbrufe: 0, stripeEreignisse: [] };
  const anlaufGeprueft = Promise.withResolvers();
  stand.anlaufGeprueft = anlaufGeprueft.promise;
  const telnyx = (ziel, methode) => {
    if (methode === "DELETE") {
      stand.freigaben.push(ziel.pathname.split("/").pop());
      return Response.json({}, { status: HTTP_OK });
    }
    if (ziel.pathname === "/v2/phone_numbers") stand.listenAbrufe += 1;
    return Response.json({ data: [], meta: { page_number: 1, page_size: 1, total_pages: 1, total_results: 0 } });
  };
  const stripe = (ziel) => {
    if (ziel.pathname === "/v1/subscriptions") {
      return Response.json({ object: "list", data: [stripeAbo({ id: ABO, status: "canceled" })], has_more: false });
    }
    if (ziel.pathname === "/v1/events") {
      anlaufGeprueft.resolve();
      return Response.json({ object: "list", data: stand.stripeEreignisse, has_more: false });
    }
    return Response.json({ object: "list", data: [], has_more: false });
  };
  stand.fetch = async (url, optionen = {}) => {
    const ziel = new URL(String(url));
    const methode = (optionen.method ?? "GET").toUpperCase();
    if (ziel.origin === TELNYX_BASIS) return telnyx(ziel, methode);
    if (ziel.origin === STRIPE_BASIS) return stripe(ziel);
    if (ziel.origin === ELEVENLABS_BASIS) {
      stand.elevenlabs.push(`${methode} ${ziel.pathname}`);
      return Response.json({}, { status: HTTP_OK });
    }
    return new Response("{}", { status: HTTP_NICHT_GEFUNDEN });
  };
  return stand;
}

function stripeKundenAblauf() {
  const { reiheStripeKundeEin, arbeiteAb } = stripeKundenWarteschlange(makeMemoryQueue);
  let verarbeite;
  return {
    reiheStripeKundeEin,
    stripeKundeVerdrahtung: { setzeHandler: (handler) => (verarbeite = handler) },
    arbeiteStripeKundenAb: () => arbeiteAb(verarbeite),
  };
}

function abhaengigkeiten({ store, runner }, laeufe, { reiheStripeKundeEin, stripeKundeVerdrahtung }) {
  return {
    config,
    store,
    audit: noop,
    callFinish: { finishCall: asyncNoop },
    lifecycle: { armMaxDurationTimer: noop, armReserveReleaseTimer: noop, reattachActiveCallByControlId: asyncNoop },
    provisioning: {
      triggerTenantProvisioning: asyncNoop,
      reiheStripeKundeEin,
      plane: async (name, intervallMs, lauf) => laeufe.set(name, { intervallMs, lauf }),
    },
    outboundGates: [],
    requestTenant: noop,
    requireTenant: noop,
    mandantAufloesen: kundeKommtVomTestSelbst,
    conversationWatchdog: {},
    ttsStore: {},
    directiveSynth: {},
    voiceRender: { render: noop, turnDirectives: noop, sayInCallVoice: noop, followupTurnDirectives: noop },
    costTruing: {},
    messaging: {},
    consultDelivery: {},
    createPortalRunner: async () => runner,
    stripeKundeVerdrahtung,
  };
}

async function hermesStarten(t, { bereitstellung = true } = {}) {
  const bisher = config.provisioning.provisioningEnabled;
  config.provisioning.provisioningEnabled = bereitstellung;
  t.after(() => {
    config.provisioning.provisioningEnabled = bisher;
  });
  const anbieter = anbieterAttrappe();
  const echtesFetch = globalThis.fetch;
  globalThis.fetch = anbieter.fetch;
  t.after(() => {
    globalThis.fetch = echtesFetch;
  });
  const pg = await makePgTestStore();
  const laeufe = new Map();
  const stripeKunden = stripeKundenAblauf();
  const { log, error, warn } = console;
  Object.assign(console, { log: noop, error: noop, warn: noop });
  t.after(() => Object.assign(console, { log, error, warn }));
  const { app, zeitplaeneAnmelden } = await buildApp(mitAbrechnungsverfolgung(mitTexterzeugung(abhaengigkeiten(pg, laeufe, stripeKunden))));
  await zeitplaeneAnmelden();
  return { ...pg, app, telnyx: anbieter, anbieter, laeufe, arbeiteStripeKundenAb: stripeKunden.arbeiteStripeKundenAb };
}

async function kundeMitBeendetemVertrag({ store, db }) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active') ON CONFLICT (id) DO NOTHING`, [KUNDE]);
  await db.query(
    `INSERT INTO number (id, tenant_id, e164, provider, status, provider_number_id, provider_agent_phone_number_id) VALUES ($1, $2, $3, 'telnyx', 'active', $4, $5)`,
    [NUMMER_ID, KUNDE, NUMMER, ANBIETER_NUMMER_ID, REGISTRIERUNG_ID],
  );
  await db.query(`INSERT INTO number (id, tenant_id, e164, provider, status) VALUES ($1, $2, NULL, 'telnyx', 'failed')`, [
    FEHLGESCHLAGENE_NUMMER_ID,
    KUNDE,
  ]);
  await store.init();
  await store.setTenantSubscription(KUNDE, { dauerhaft: true, zustand: "beendet" });
  await store.setContractEndCleanupPending(KUNDE, { numberReleasePending: true });
}

async function kundeMitLaufendemAbo({ store, db, runner }) {
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $2)`, [KUNDE, KUNDE_SUB]);
  await db.query(
    `INSERT INTO number (id, tenant_id, e164, provider, status, provider_number_id, provider_agent_phone_number_id) VALUES ($1, $2, $3, 'telnyx', 'active', $4, $5)`,
    [NUMMER_ID, KUNDE, NUMMER, ANBIETER_NUMMER_ID, REGISTRIERUNG_ID],
  );
  await store.init();
  await store.setTenantStripe(KUNDE, { customerId: STRIPE_KUNDE });
  await store.setTenantSubscription(KUNDE, { dauerhaft: true, zustand: "aktiv", planSlug: "starter", subscriptionId: ABO, cancelAtPeriodEnd: false });
  const accounts = webAuth.makeAccounts(runner);
  const { tenantId } = await accounts.upsertOnFirstLogin({ sub: KUNDE_SUB, email: KUNDE_MAIL });
  if (tenantId !== KUNDE) throw new Error(`Testaufbau: Konto zeigt auf ${tenantId} statt ${KUNDE}`);
  await accounts.setStatus(KUNDE, "active");
}

async function mitLaufendemServer(t, ablauf, start) {
  const hermes = await hermesStarten(t, start);
  await hermes.anbieter.anlaufGeprueft;
  await kundeMitLaufendemAbo(hermes);
  const server = await new Promise((fertig) => {
    const laufend = hermes.app.listen(0, "127.0.0.1", () => fertig(laufend));
  });
  try {
    return await ablauf({ ...hermes, basis: `${LOKAL}${server.address().port}` });
  } finally {
    await new Promise((zu) => server.close(zu));
  }
}

function anfrageSenden(basis, { pfad, methode, kopf = {}, rumpf }) {
  const ziel = new URL(`${basis}${pfad}`);
  return new Promise((fertig, scheitern) => {
    const anfrage = anfrageMitFrist(
      { hostname: ziel.hostname, port: ziel.port, path: `${ziel.pathname}${ziel.search}`, method: methode, headers: kopf },
      (antwort) => {
        antwort.resume();
        antwort.on("end", () => fertig({ status: antwort.statusCode, datum: antwort.headers.date }));
      },
    );
    anfrage.on("error", scheitern);
    anfrage.end(rumpf);
  });
}

async function aboEndeMelden(basis) {
  const rumpf = JSON.stringify({
    id: `evt_zeitplan_app_${crypto.randomUUID()}`,
    type: "customer.subscription.deleted",
    created: PERIODE.beginn,
    data: { object: { object: "subscription", id: ABO, status: "canceled", customer: STRIPE_KUNDE, metadata: { tenant_ref: KUNDE } } },
  });
  const { datum } = await anfrageSenden(basis, { pfad: "/", methode: "GET" });
  const zeit = Math.floor(Date.parse(datum) / MS_PER_S);
  const mac = crypto.createHmac("sha256", STRIPE_ROUTEN_GEHEIMNIS).update(`${zeit}.${rumpf}`).digest("hex");
  const kopf = { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(rumpf), "Stripe-Signature": `t=${zeit},v1=${mac}` };
  return anfrageSenden(basis, { pfad: STRIPE_MELDUNG_PFAD, methode: "POST", kopf, rumpf });
}

async function sitzungsCookie(runner) {
  const sitzung = await webAuth.makeSessions(runner).create({ sub: KUNDE_SUB, tenantId: KUNDE, ttlSeconds: SITZUNG_DAUER_S });
  return `${webAuth.SESSION_COOKIE_NAME}=${encodeURIComponent(webAuth.signValue(sitzung.id, WEB_SITZUNGS_GEHEIMNIS))}`;
}

const freigabeOffen = async (store) => (await store.tenantsPendingContractEndCleanup()).some((eintrag) => eintrag.id === KUNDE);

async function nummerStatus(db, id = NUMMER_ID) {
  const { rows } = await db.query(`SELECT status FROM number WHERE id = $1`, [id]);
  return rows[0]?.status;
}

async function pruefeRegistrierungGeloescht({ anbieter, db }) {
  assert.deepEqual(
    anbieter.elevenlabs,
    [REGISTRIERUNG_LOESCHEN],
    "ElevenLabs bekommt genau ein DELETE für die Registrierung der Nummer, sonst bleibt sie beim Anbieter liegen",
  );
  assert.equal(await nummerStatus(db), "released", "die Nummer ist bei Hermes freigegeben");
}

async function pruefeFreigabeOhneElevenlabs({ anbieter, db }) {
  assert.deepEqual(anbieter.freigaben, [ANBIETER_NUMMER_ID], "auch ohne Bereitstellung bekommt Telnyx die Freigabe der Nummer");
  assert.equal(await nummerStatus(db), "released", "die Nummer ist bei Hermes freigegeben");
  assert.deepEqual(anbieter.elevenlabs, [], "ist die Bereitstellung aus, geht kein Aufruf an ElevenLabs");
}

test("Zeitplan-App-Nummern-1: vom echten Start aus gibt der Lauf contract-end die Nummer bei Telnyx frei, löscht ihre Registrierung bei ElevenLabs und schließt auch eine fehlgeschlagene Nummer ab, danach ist keine Freigabe offen", async (t) => {
  const hermes = await hermesStarten(t);
  await kundeMitBeendetemVertrag(hermes);

  assert.equal(await nummerStatus(hermes.db, FEHLGESCHLAGENE_NUMMER_ID), "failed", "Ausgangslage: die Nummer ist fehlgeschlagen");

  const { lauf } = hermes.laeufe.get(VERTRAGSENDE_LAUF);
  await lauf.lauf();

  assert.deepEqual(hermes.telnyx.freigaben, [ANBIETER_NUMMER_ID], "Telnyx bekommt die Freigabe der Nummer");
  await pruefeRegistrierungGeloescht(hermes);
  assert.equal(await nummerStatus(hermes.db, FEHLGESCHLAGENE_NUMMER_ID), "released", "auch die fehlgeschlagene Nummer ist freigegeben");
  assert.equal(await freigabeOffen(hermes.store), false, "nach gelungener Freigabe ist numberReleasePending: false");
});

test("Zeitplan-App-Nummern-2: vom echten Start aus ist abgleich-nummern täglich geplant, läuft nicht beim Start und fragt im Lauf die Nummern bei Telnyx ab", async (t) => {
  const hermes = await hermesStarten(t);
  const plan = hermes.laeufe.get(NUMMERN_ABGLEICH_LAUF);
  assert.equal(plan.intervallMs, TAG_MS, "abgleich-nummern läuft alle 24 h");
  assert.equal(hermes.telnyx.listenAbrufe, 0, "abgleich-nummern läuft nicht beim Start");

  await plan.lauf.lauf();

  assert.equal(hermes.telnyx.listenAbrufe, 1, "der Lauf abgleich-nummern ruft den Abgleich, der die Nummern bei Telnyx liest");
});

test("Zeitplan-App-Nummern-3: vom echten Start aus gibt die Stripe-Meldung customer.subscription.deleted die Nummer bei Telnyx frei und löscht ihre Registrierung bei ElevenLabs", async (t) => {
  await mitLaufendemServer(t, async (hermes) => {
    assert.equal((await aboEndeMelden(hermes.basis)).status, HTTP_OK, "die signierte Stripe-Meldung wird angenommen");
    await hermes.arbeiteStripeKundenAb();

    assert.deepEqual(hermes.telnyx.freigaben, [ANBIETER_NUMMER_ID], "das Abo-Ende aus der Stripe-Meldung gibt die Nummer bei Telnyx frei");
    await pruefeRegistrierungGeloescht(hermes);
    assert.equal(await freigabeOffen(hermes.store), false, "nach gelungener Freigabe ist numberReleasePending: false");
  });
});

test("Zeitplan-App-Nummern-4: vom echten Start aus gibt der Abgleich im Selbstbedienungs-Rückweg bei beendetem Abo die Nummer bei Telnyx frei und löscht ihre Registrierung bei ElevenLabs", async (t) => {
  await mitLaufendemServer(t, async (hermes) => {
    const cookie = await sitzungsCookie(hermes.runner);
    await anfrageSenden(hermes.basis, { pfad: RUECKWEG_PFAD, methode: "GET", kopf: { Cookie: cookie } });

    assert.deepEqual(hermes.telnyx.freigaben, [ANBIETER_NUMMER_ID], "der Abgleich des Rückwegs gibt die Nummer bei Telnyx frei");
    await pruefeRegistrierungGeloescht(hermes);
    assert.equal(await freigabeOffen(hermes.store), false, "nach gelungener Freigabe ist numberReleasePending: false");
  });
});

test("Zeitplan-App-Nummern-5: vom echten Start aus gibt der stündliche Abgleich bei beendetem Abo die Nummer bei Telnyx frei und löscht ihre Registrierung bei ElevenLabs", async (t) => {
  const hermes = await hermesStarten(t);
  await hermes.anbieter.anlaufGeprueft;
  await kundeMitLaufendemAbo(hermes);
  hermes.anbieter.stripeEreignisse = [
    {
      id: `evt_stuendlich_${crypto.randomUUID()}`,
      object: "event",
      type: "customer.subscription.deleted",
      created: PERIODE.beginn,
      data: { object: { object: "subscription", id: ABO, status: "canceled", customer: STRIPE_KUNDE } },
    },
  ];
  const plan = hermes.laeufe.get(STUENDLICHER_ABGLEICH_LAUF);
  assert.equal(plan.intervallMs, STUNDE_MS, "der Abgleich läuft stündlich");

  await plan.lauf.lauf();

  assert.deepEqual(hermes.telnyx.freigaben, [ANBIETER_NUMMER_ID], "der stündliche Abgleich gibt die Nummer des beendeten Abos bei Telnyx frei");
  await pruefeRegistrierungGeloescht(hermes);
  assert.equal(await freigabeOffen(hermes.store), false, "nach gelungener Freigabe ist numberReleasePending: false");
});

test("Zeitplan-App-Nummern-6: ist die Bereitstellung aus, gibt der Lauf contract-end die Nummer bei Telnyx frei und ruft ElevenLabs nicht", async (t) => {
  const hermes = await hermesStarten(t, { bereitstellung: false });
  await kundeMitBeendetemVertrag(hermes);

  const { lauf } = hermes.laeufe.get(VERTRAGSENDE_LAUF);
  await lauf.lauf();

  await pruefeFreigabeOhneElevenlabs(hermes);
});

test("Zeitplan-App-Nummern-7: ist die Bereitstellung aus, gibt die Stripe-Meldung customer.subscription.deleted die Nummer bei Telnyx frei und ruft ElevenLabs nicht", async (t) => {
  await mitLaufendemServer(
    t,
    async (hermes) => {
      assert.equal((await aboEndeMelden(hermes.basis)).status, HTTP_OK, "die signierte Stripe-Meldung wird angenommen");
      await hermes.arbeiteStripeKundenAb();

      await pruefeFreigabeOhneElevenlabs(hermes);
    },
    { bereitstellung: false },
  );
});

test("Zeitplan-App-Nummern-8: ist die Bereitstellung aus, gibt der Selbstbedienungs-Rückweg bei beendetem Abo die Nummer bei Telnyx frei und ruft ElevenLabs nicht", async (t) => {
  await mitLaufendemServer(
    t,
    async (hermes) => {
      const cookie = await sitzungsCookie(hermes.runner);
      await anfrageSenden(hermes.basis, { pfad: RUECKWEG_PFAD, methode: "GET", kopf: { Cookie: cookie } });

      await pruefeFreigabeOhneElevenlabs(hermes);
    },
    { bereitstellung: false },
  );
});
