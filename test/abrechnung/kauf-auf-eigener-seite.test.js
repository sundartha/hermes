import assert from "node:assert/strict";
import { test } from "node:test";

import express from "express";

import request from "../gemeinsam/testserver-anfrage.mjs";
import { makePgTestStore } from "../pg-helpers.js";
import { config } from "../../src/config.ts";
import { SESSION_COOKIE_NAME, makeAccounts, makeSessions, signValue } from "../../src/kundenkonto/web-auth.js";
import { wireWebLogin } from "../../src/wiring/web-login.js";
import { angehalteneZeit, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { makeStripeStub } from "../helpers.js";
import { webLoginBasisKonfiguration } from "../gemeinsam/web-login-konfiguration.js";
import { STRIPE_GRUNDUMGEBUNG_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";

const SESSION_GEHEIMNIS = webLoginBasisKonfiguration("").auth.sessionSecret;
const SUB = "sub-eigene-kasse";
const TENANT = "t_sub-eigene-kasse";
const CUSTOMER = "cus_eigene_kasse";
const ABO = "sub_eigene_kasse";
const PUBLIC_URL = "https://hermes.eigene-kasse.test";
const STARTER_PREIS = "price_starter_eigene_kasse";
const BUSINESS_PREIS = "price_business_eigene_kasse";
const EINRICHTUNG_PREIS = "price_einrichtung_eigene_kasse";
const VEROEFFENTLICHBARER_SCHLUESSEL = "pk_test_eigene_kasse_oeffentlich";
const SITZUNGEN_PFAD = "/v1/checkout/sessions";
const PORTAL_PFAD = "/v1/billing_portal/sessions";
const PORTAL_URL = "https://billing.stripe.test/p/session/eigene-kasse";
const KASSE = "/api/self-service/billing/checkout-session";
const ALTE_BEZAHLSEITE = "/api/self-service/billing/setup-checkout";
const ZAHLUNGSSTATUS = "/api/self-service/billing/status";
const PERIODENENDE = 1893456000;
const SITZUNG_TTL_S = 3600;
const WORKOS_BASIS = "https://api.workos.test";
const STRIPE_STOERUNG = 500;
const FASSUNG_MUSTER = /^[0-9a-f]{16}$/;
const STRIPE_METADATEN_HOECHSTLAENGE = 500;
const WIDERRUF_ANFANG = {
  de: "Ich verlange ausdrücklich, dass Sundartha vor Ablauf der Widerrufsfrist mit der Leistung beginnt.",
  en: "I expressly request that Sundartha begins providing the service before the withdrawal period expires.",
};
const ISO_ZEIT_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
const FELDER_NUR_FUER_DIE_STRIPE_SEITE = ["success_url", "cancel_url", "custom_text", "consent_collection"];

const withStripeStub = makeStripeStub(config, STRIPE_GRUNDUMGEBUNG_SCHLUESSEL);

const stripeFehler = (status, code) =>
  Response.json({ error: { type: "api_error", code, message: code } }, { status });

function stripeAttrappe() {
  const sitzungen = new Map();
  const aufrufe = [];
  const stoerung = { anlegen: null, ungueltigMachen: null };
  let laufnummer = 0;

  function anlegen(felder) {
    if (stoerung.anlegen) return stoerung.anlegen();
    laufnummer += 1;
    const id = `cs_eigene_kasse_${laufnummer}`;
    const elements = felder.get("ui_mode") === "elements";
    const sitzung = {
      id,
      object: "checkout.session",
      customer: felder.get("customer"),
      status: "open",
      ui_mode: elements ? "elements" : "hosted_page",
      url: elements ? null : `https://checkout.stripe.test/c/${id}`,
      client_secret: elements ? `${id}_secret_vom_double` : null,
    };
    sitzungen.set(id, sitzung);
    return Response.json(sitzung);
  }

  function ungueltigMachen(id) {
    if (stoerung.ungueltigMachen) return stoerung.ungueltigMachen(id);
    const sitzung = sitzungen.get(id);
    sitzung.status = "expired";
    return Response.json(sitzung);
  }

  function auflisten(adresse) {
    const kunde = adresse.searchParams.get("customer");
    const offen = [...sitzungen.values()].filter((s) => s.customer === kunde && s.status === "open");
    return Response.json({ object: "list", data: offen, has_more: false, url: SITZUNGEN_PFAD });
  }

  function metadatenZuLang(felder) {
    return [...felder].some(([feld, wert]) => feld.startsWith("metadata[") && wert.length > STRIPE_METADATEN_HOECHSTLAENGE);
  }

  const WEGE = [
    ["POST", /^\/v1\/billing_portal\/sessions$/, () => Response.json({ id: "bps_eigene_kasse", url: PORTAL_URL, customer: CUSTOMER })],
    ["GET", /^\/v1\/checkout\/sessions$/, (adresse) => auflisten(adresse)],
    ["POST", /^\/v1\/checkout\/sessions$/, (_adresse, felder) =>
      (metadatenZuLang(felder) ? stripeFehler(400, "metadata_value_too_long") : anlegen(felder))],
    ["POST", /^\/v1\/checkout\/sessions\/([^/]+)\/expire$/, (_adresse, _felder, id) => ungueltigMachen(id)],
    ["GET", /^\/v1\/checkout\/sessions\/([^/]+)$/, (_adresse, _felder, id) => Response.json(sitzungen.get(id))],
  ];

  async function fetchAttrappe(ziel, init = {}) {
    const adresse = new URL(String(ziel));
    const methode = init.method ?? "GET";
    const felder = new URLSearchParams(String(init.body ?? ""));
    aufrufe.push({ pfad: adresse.pathname, methode, felder, kopf: new Headers(init.headers) });
    for (const [wegMethode, muster, antwort] of WEGE) {
      const treffer = methode === wegMethode && adresse.pathname.match(muster);
      if (treffer) return antwort(adresse, felder, treffer[1]);
    }
    return Response.json({ id: CUSTOMER });
  }

  const angelegt = () => aufrufe.filter((a) => a.pfad === SITZUNGEN_PFAD && a.methode === "POST");
  return {
    aufrufe,
    fetchAttrappe,
    sitzungen,
    angelegt,
    stoere: (vorgang, antwort) => {
      stoerung[vorgang] = antwort;
    },
    anSitzungen: () => aufrufe.filter((a) => a.pfad.startsWith(SITZUNGEN_PFAD)),
  };
}

function konfiguration(abrechnungAenderung = {}) {
  const basis = webLoginBasisKonfiguration(WORKOS_BASIS);
  return {
    ...config,
    tenancy: { ...config.tenancy, selfServiceEnabled: true, multiTenant: true },
    auth: { ...config.auth, ...basis.auth, workosManagementApiKey: "" },
    server: { ...config.server, publicUrl: PUBLIC_URL, webDistDir: "" },
    billing: {
      ...config.billing,
      paymentEnabled: true,
      paymentCurrency: "eur",
      stripeStarterPriceId: STARTER_PREIS,
      stripeBusinessPriceId: BUSINESS_PREIS,
      stripeNumberSetupPriceId: EINRICHTUNG_PREIS,
      stripePublishableKey: VEROEFFENTLICHBARER_SCHLUESSEL,
      stripeCustomerRetryDelayMs: 0,
      ...abrechnungAenderung,
    },
    safety: { ...config.safety, ...basis.safety },
  };
}

function abo(zustand) {
  if (zustand === "ohne_abo") return { zustand };
  return { subscriptionId: ABO, planSlug: "starter", currentPeriodEnd: PERIODENENDE, cancelAtPeriodEnd: false, zustand, endetAm: null };
}

async function anmelden(runner) {
  const accounts = makeAccounts(runner);
  const sessions = makeSessions(runner);
  await accounts.upsertOnFirstLogin({ sub: SUB, email: "eigene-kasse@kunde.de" });
  await accounts.setStatus(TENANT, "suspended");
  const { id } = await sessions.create({ sub: SUB, tenantId: TENANT, ttlSeconds: SITZUNG_TTL_S });
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(signValue(id, SESSION_GEHEIMNIS))}`;
}

async function starteHermes(zustand, abrechnungAenderung) {
  const { store, runner } = await makePgTestStore();
  store.load().tenants.push({ id: TENANT, status: "suspended", idpSubject: SUB });
  store.save();
  await store.drainFlushes();
  await store.setTenantStripe(TENANT, { customerId: CUSTOMER, paymentMethodId: null });
  await store.setTenantSubscription(TENANT, abo(zustand));
  const app = express();
  app.use(express.json());
  await wireWebLogin({
    sendeAlarm: () => {},
    app,
    config: konfiguration(abrechnungAenderung),
    store,
    audit: () => {},
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    createPortalRunner: () => runner,
    stripeWebhookPath: "/webhooks/stripe",
    appPath: "/app",
    zeitplan: { plane: async () => {} },
  });
  const cookie = await anmelden(runner);
  const server = await new Promise((fertig) => {
    const laufend = app.listen(0, "127.0.0.1", () => fertig(laufend));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    cookie,
    close: () => new Promise((fertig) => server.close(fertig)),
  };
}

async function mitHermes(zustand, ablauf, abrechnungAenderung) {
  const stripe = stripeAttrappe();
  const hermes = await starteHermes(zustand, abrechnungAenderung);
  try {
    await withStripeStub(stripe.fetchAttrappe, () => ablauf(hermes, stripe));
  } finally {
    await hermes.close();
  }
}

async function zahlungsstatus(hermes, sprache) {
  const res = await request("GET", `${hermes.base}${ZAHLUNGSSTATUS}?sprache=${sprache}`, { cookie: hermes.cookie });
  assert.equal(res.status, 200, res.body);
  return JSON.parse(res.body);
}

function alsJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function kaufen(hermes, body, cookie = hermes.cookie) {
  const res = await request("POST", `${hermes.base}${KASSE}`, { cookie, body });
  return { status: res.status, roh: res.body, koerper: alsJson(res.body) };
}

async function kaufenMitZustimmung(hermes, plan, sprache = "de") {
  const { zustimmung } = await zahlungsstatus(hermes, sprache);
  return kaufen(hermes, { plan, sprache, zustimmung: { fassung: zustimmung?.fassung } });
}

const rueckkehrNach = (plan) =>
  `${PUBLIC_URL}/api/self-service/billing/return?session_id={CHECKOUT_SESSION_ID}&plan=${plan}`;

function einzigeAngelegte(stripe) {
  const angelegt = stripe.angelegt();
  assert.equal(angelegt.length, 1, `genau eine neue Checkout-Sitzung bei Stripe, sind aber ${angelegt.length}`);
  return angelegt[0].felder;
}

const TARIFE = [
  ["starter", STARTER_PREIS],
  ["business", BUSINESS_PREIS],
];

for (const [plan, tarifpreis] of TARIFE) {
  for (const sprache of ["de", "en"]) {
    test(`Kunde ohne Abo kauft ${plan} auf unserer Seite (${sprache}): er bekommt client_secret und veröffentlichbaren Schlüssel, die Sitzung hat Tarif, Einrichtung und seine Zustimmung`, async () => {
      await mitHermes("ohne_abo", async (hermes, stripe) => {
        const gezeigt = (await zahlungsstatus(hermes, sprache)).zustimmung;
        steuereTestUhr({ art: "anhalten" });
        const antwort = await kaufen(hermes, { plan, sprache, zustimmung: { fassung: gezeigt?.fassung } });

        assert.equal(antwort.status, 200, antwort.roh);
        const felder = einzigeAngelegte(stripe);
        const [sitzung] = stripe.sitzungen.values();
        assert.deepEqual(antwort.koerper, {
          clientSecret: sitzung.client_secret,
          publishableKey: VEROEFFENTLICHBARER_SCHLUESSEL,
        });
        assert.equal(felder.get("ui_mode"), "elements", "die Zahlungsfelder kommen auf unsere Seite, nicht auf die Bezahlseite von Stripe");
        assert.equal(felder.get("mode"), "subscription");
        assert.equal(felder.get("customer"), CUSTOMER, "die Sitzung gehört dem eigenen Stripe-Kunden");
        assert.equal(felder.get("line_items[0][price]"), tarifpreis);
        assert.equal(felder.get("line_items[0][quantity]"), "1");
        assert.equal(felder.get("line_items[1][price]"), EINRICHTUNG_PREIS, "die Einrichtung Rufnummer ist die zweite Position");
        assert.equal(felder.get("line_items[1][quantity]"), "1");
        assert.equal(felder.get("line_items[2][price]"), null, "genau zwei Positionen");
        assert.equal(felder.get("automatic_tax[enabled]"), "true", "Stripe berechnet die Steuer");
        assert.equal(felder.get("return_url"), rueckkehrNach(plan), "nach einer Bankfreigabe kommt der Kunde über den bestehenden Abgleich zurück");
        assert.equal(felder.get("metadata[zustimmung_wortlaut]"), gezeigt.text, "genau der gezeigte Wortlaut steht an der Sitzung");
        const am = felder.get("metadata[zustimmung_am]") ?? "";
        assert.match(am, ISO_ZEIT_UTC, "der Zeitpunkt der Zustimmung steht als ISO-Zeit in UTC an der Sitzung");
        assert.equal(Date.parse(am), Date.parse(angehalteneZeit()), "der Zeitpunkt ist der des Kaufs");
        const verboten = [...felder.keys()].filter((feld) => FELDER_NUR_FUER_DIE_STRIPE_SEITE.some((f) => feld.startsWith(f)));
        assert.deepEqual(verboten, [], "Felder, die Stripe bei ui_mode=elements ablehnt, fehlen");
      });
    });
  }
}

for (const zustand of ["aktiv", "zahlung_offen"]) {
  test(`Kunde mit laufendem Abo (${zustand}) will kaufen: 409 subscription_exists mit dem Zustand, keine Sitzung, kein Aufruf an die Checkout-Sitzungen`, async () => {
    await mitHermes(zustand, async (hermes, stripe) => {
      const antwort = await kaufenMitZustimmung(hermes, "starter");
      assert.equal(antwort.status, 409, antwort.roh);
      assert.deepEqual(antwort.koerper, { error: "subscription_exists", zustand });
      assert.deepEqual(stripe.anSitzungen().map((a) => `${a.methode} ${a.pfad}`), [], "Stripe wird nach keiner Checkout-Sitzung gefragt");
      assert.equal(stripe.aufrufe.filter((a) => a.pfad === PORTAL_PFAD).length, 0, "keine Umleitung ins Kundenportal");
    });
  });
}

test("ist eine offene Sitzung inzwischen bezahlt, entsteht keine neue: 409 subscription_exists", async () => {
  await mitHermes("ohne_abo", async (hermes, stripe) => {
    await kaufenMitZustimmung(hermes, "starter");
    const [erste] = stripe.sitzungen.values();
    stripe.stoere("ungueltigMachen", () => {
      erste.status = "complete";
      return stripeFehler(400, "checkout_session_not_open");
    });

    const antwort = await kaufenMitZustimmung(hermes, "business");
    assert.equal(antwort.status, 409, antwort.roh);
    assert.equal(antwort.koerper.error, "subscription_exists");
    assert.equal(antwort.koerper.clientSecret, undefined);
    assert.equal(stripe.angelegt().length, 1, "neben der bezahlten Sitzung entsteht keine zweite");
  });
});

test("Kunde öffnet erst Starter, dann Pro: die Starter-Sitzung ist bei Stripe ungültig, bevor die Pro-Sitzung entsteht", async () => {
  await mitHermes("ohne_abo", async (hermes, stripe) => {
    await kaufenMitZustimmung(hermes, "starter");
    const antwort = await kaufenMitZustimmung(hermes, "business");

    assert.equal(antwort.status, 200, antwort.roh);
    const [starter, pro] = stripe.sitzungen.values();
    assert.equal(starter.status, "expired", "die Starter-Sitzung lässt sich nicht mehr bezahlen");
    assert.equal(antwort.koerper.clientSecret, pro.client_secret, "der Kunde bekommt die Pro-Sitzung");
    const ablaufBei = stripe.aufrufe.findIndex((a) => a.pfad === `${SITZUNGEN_PFAD}/${starter.id}/expire`);
    const anlegenBei = stripe.aufrufe.lastIndexOf(stripe.angelegt()[1]);
    assert.ok(ablaufBei !== -1 && ablaufBei < anlegenBei, "Stripe macht Starter ungültig, bevor Pro angelegt wird");
  });
});

test("Kunde öffnet erst die alte Stripe-Bezahlseite, dann unsere Seite: die alte Sitzung ist bei Stripe ungültig", async () => {
  await mitHermes("ohne_abo", async (hermes, stripe) => {
    const alt = await request("POST", `${hermes.base}${ALTE_BEZAHLSEITE}`, { cookie: hermes.cookie, body: { plan: "starter", sprache: "de" } });
    assert.equal(alt.status, 200, alt.body);
    const antwort = await kaufenMitZustimmung(hermes, "business");

    assert.equal(antwort.status, 200, antwort.roh);
    const [bezahlseite, eigene] = stripe.sitzungen.values();
    assert.equal(bezahlseite.status, "expired", "die Sitzung der alten Bezahlseite lässt sich nicht mehr bezahlen");
    assert.equal(eigene.status, "open");
  });
});

test("Kauf ohne Zustimmung: 400 consent_required, kein Aufruf an Stripe, kein client_secret", async () => {
  await mitHermes("ohne_abo", async (hermes, stripe) => {
    const antwort = await kaufen(hermes, { plan: "starter", sprache: "de" });
    assert.equal(antwort.status, 400, antwort.roh);
    assert.deepEqual(antwort.koerper, { error: "consent_required" });
    assert.deepEqual(stripe.aufrufe, [], "ohne Zustimmung geht nichts an Stripe");
  });
});

const VERALTETE_FASSUNGEN = [
  ["eine erfundene Fassung", "de", () => "0000000000000000"],
  ["die Fassung der anderen Sprache", "en", async (hermes) => (await zahlungsstatus(hermes, "de")).zustimmung?.fassung],
];

for (const [fall, sprache, fassungVon] of VERALTETE_FASSUNGEN) {
  test(`Kauf mit ${fall}: 409 consent_outdated mit dem aktuellen Wortlaut, kein Aufruf an Stripe`, async () => {
    await mitHermes("ohne_abo", async (hermes, stripe) => {
      const aktuell = (await zahlungsstatus(hermes, sprache)).zustimmung;
      const antwort = await kaufen(hermes, { plan: "starter", sprache, zustimmung: { fassung: await fassungVon(hermes) } });
      assert.equal(antwort.status, 409, antwort.roh);
      assert.deepEqual(antwort.koerper, {
        error: "consent_outdated",
        zustimmung: { text: aktuell.text, fassung: aktuell.fassung },
      });
      assert.deepEqual(stripe.aufrufe, [], "mit veralteter Zustimmung geht nichts an Stripe");
    });
  });
}

const STRIPE_SCHEITERT = [
  ["Stripe meldet beim Anlegen einen Fehler", (stripe) => stripe.stoere("anlegen", () => stripeFehler(STRIPE_STOERUNG, "api_error"))],
  [
    "Stripe ist beim Anlegen nicht erreichbar",
    (stripe) =>
      stripe.stoere("anlegen", () => {
        throw new TypeError("fetch failed");
      }),
  ],
];

for (const [fall, stoeren] of STRIPE_SCHEITERT) {
  test(`${fall}: 502 billing_unavailable und genau ein Versuch, eine Sitzung anzulegen`, async () => {
    await mitHermes("ohne_abo", async (hermes, stripe) => {
      stoeren(stripe);
      const antwort = await kaufenMitZustimmung(hermes, "starter");
      assert.deepEqual({ status: antwort.status, koerper: antwort.koerper }, { status: 502, koerper: { error: "billing_unavailable" } });
      assert.equal(stripe.angelegt().length, 1, "Hermes legt keine zweite Sitzung an");
    });
  });
}

test("ohne Anmeldung: 401, und Stripe wird nicht gefragt", async () => {
  await mitHermes("ohne_abo", async (hermes, stripe) => {
    const antwort = await kaufen(hermes, { plan: "starter", sprache: "de", zustimmung: { fassung: "0000000000000000" } }, "");
    assert.equal(antwort.status, 401, antwort.roh);
    assert.deepEqual(stripe.aufrufe, []);
  });
});

function mitMitschrift(ablauf) {
  const zeilen = [];
  const original = {};
  for (const art of ["log", "info", "warn", "error", "debug"]) {
    original[art] = console[art];
    console[art] = (...teile) => zeilen.push(teile.map((t) => (t instanceof Error ? `${t.message}\n${t.stack}` : String(t))).join(" "));
  }
  return Promise.resolve()
    .then(() => ablauf(zeilen))
    .finally(() => Object.assign(console, original));
}

test("der geheime Stripe-Schlüssel steht in keiner Antwort und keiner Logzeile, ob Kauf gelingt, abgelehnt wird oder Stripe scheitert", async () => {
  await mitHermes("ohne_abo", async (hermes, stripe) => {
    await mitMitschrift(async (zeilen) => {
      const antworten = [
        await kaufenMitZustimmung(hermes, "starter"),
        await kaufen(hermes, { plan: "starter", sprache: "de" }),
        await kaufen(hermes, { plan: "starter", sprache: "de", zustimmung: { fassung: "0000000000000000" } }),
        await kaufen(hermes, { sprache: "de" }),
      ];
      stripe.stoere("anlegen", () => stripeFehler(STRIPE_STOERUNG, "api_error"));
      antworten.push(await kaufenMitZustimmung(hermes, "business"));

      const [ersterAufruf] = stripe.aufrufe;
      const geheim = ersterAufruf?.kopf.get("authorization")?.replace(/^Bearer /, "");
      assert.equal(geheim, STRIPE_GRUNDUMGEBUNG_SCHLUESSEL, "Testaufbau: Hermes spricht Stripe mit dem geheimen Schlüssel an");
      assert.deepEqual(antworten.map((a) => a.status), [200, 400, 409, 400, 502]);
      for (const antwort of antworten) assert.ok(!antwort.roh.includes(geheim), `Antwort ${antwort.status} enthält den geheimen Schlüssel`);
      const verraeterisch = zeilen.filter((zeile) => zeile.includes(geheim));
      assert.deepEqual(verraeterisch, [], "keine Logzeile enthält den geheimen Schlüssel");
    });
  });
});

test("ist kein veröffentlichbarer Schlüssel eingestellt: 503 publishable_key_unconfigured, und Stripe wird nicht gefragt", async () => {
  await mitHermes(
    "ohne_abo",
    async (hermes, stripe) => {
      const antwort = await kaufenMitZustimmung(hermes, "starter");
      assert.equal(antwort.status, 503, antwort.roh);
      assert.deepEqual(antwort.koerper, { error: "publishable_key_unconfigured" });
      assert.deepEqual(stripe.aufrufe, [], "ohne veröffentlichbaren Schlüssel keine Sitzung, die niemand bezahlen kann");
    },
    { stripePublishableKey: "" },
  );
});

test("Zahlungsstatus liefert den Widerrufs-Wortlaut zur Anzeige mit seiner Fassung, je Sprache", async () => {
  await mitHermes("ohne_abo", async (hermes) => {
    const de = (await zahlungsstatus(hermes, "de")).zustimmung;
    const en = (await zahlungsstatus(hermes, "en")).zustimmung;
    assert.ok(de?.text?.startsWith(WIDERRUF_ANFANG.de), `deutscher Widerrufs-Wortlaut, ist aber ${JSON.stringify(de)}`);
    assert.ok(en?.text?.startsWith(WIDERRUF_ANFANG.en), `englischer Widerrufs-Wortlaut, ist aber ${JSON.stringify(en)}`);
    assert.match(de.fassung, FASSUNG_MUSTER);
    assert.match(en.fassung, FASSUNG_MUSTER);
    assert.notEqual(de.fassung, en.fassung, "verschiedene Wortlaute haben verschiedene Fassungen");
    const nochmal = await zahlungsstatus(hermes, "de");
    assert.deepEqual(nochmal.zustimmung, de, "dieselbe Sprache ergibt dieselbe Fassung");
  });
});

for (const sprache of ["de", "en"]) {
  test(`der Widerrufs-Wortlaut (${sprache}) passt in ein Metadatenfeld von Stripe (höchstens ${STRIPE_METADATEN_HOECHSTLAENGE} Zeichen)`, async () => {
    await mitHermes("ohne_abo", async (hermes) => {
      const { zustimmung } = await zahlungsstatus(hermes, sprache);
      assert.ok(zustimmung?.text, "der Zahlungsstatus liefert den Wortlaut");
      assert.ok(
        zustimmung.text.length <= STRIPE_METADATEN_HOECHSTLAENGE,
        `${zustimmung.text.length} Zeichen, Stripe lehnt Metadaten über ${STRIPE_METADATEN_HOECHSTLAENGE} Zeichen ab`,
      );
    });
  });
}
