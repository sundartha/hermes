import assert from "node:assert/strict";
import { test } from "node:test";

import { legeStripeBestandAn } from "../gemeinsam/nachbau.js";
import { FOLGEPERIODE, PERIODE, PRO, STARTER, aboVon, kennungenVon, mitEingerichteterKarte, rechnungVon, starterBestand, ueberfaelligerBestand, wechselvorschauVon } from "../gemeinsam/stripe-bestand.js";
import { PLAN_PRICE_BOOT_ENV } from "../helpers.js";
import {
  antwortVon,
  beschreibeBefunde,
  ladeFassung,
  pruefeAntwort,
  pruefeWert,
} from "./anbieter-pruefung.js";
import { alleStripeMeldungenZugestellt } from "./ersatz-kauf-melden.js";
import { antworteMit, starteEmpfaenger, starteErsatz, ZUGANGS_KOPF } from "./ersatz-starten.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const DIENST = "stripe";
const PFADE_PFAD = "/ersatz/pfade";
const EREIGNIS_ART = "checkout.session.completed";
const EREIGNIS_SCHEMA = ["components", "schemas", "event"];
const SITZUNG_SCHEMA = ["components", "schemas", "checkout.session"];
const TARIF_PREIS = PLAN_PRICE_BOOT_ENV.STRIPE_STARTER_PRICE_ID;
const MANDANT = "mandant_ersatz_beschreibung";
const RUECKKEHR = "https://agent.test/rueckkehr";

const ohneHilfswege = (eintrag) =>
  eintrag.vorlage !== "/status" && !eintrag.vorlage.startsWith("/ersatz/");
const schluesselVon = ({ methode, vorlage }) => `${methode} ${vorlage}`;

function stripe(ersatz, { methode = "GET", pfad, felder }) {
  const koerper = felder
    ? {
        body: new URLSearchParams(felder),
        headers: { ...ZUGANGS_KOPF, "content-type": "application/x-www-form-urlencoded" },
      }
    : { headers: ZUGANGS_KOPF };
  return ersatz.hole(pfad, { method: methode, ...koerper });
}

async function stripeJson(ersatz, anfrage) {
  const antwort = await stripe(ersatz, anfrage);
  const text = await antwort.text();
  assert.equal(
    antwort.status,
    HTTP_OK,
    `${anfrage.methode ?? "GET"} ${anfrage.pfad} mit Zugang antwortet 200, war ${antwort.status}: ${text.slice(0, 200)}`,
  );
  return JSON.parse(text);
}

const kundeAnlegen = (ersatz) =>
  stripe(ersatz, {
    methode: "POST",
    pfad: "/v1/customers",
    felder: { "metadata[tenant_ref]": MANDANT },
  });

const kasseOeffnen = (ersatz, kunde) =>
  stripe(ersatz, {
    methode: "POST",
    pfad: "/v1/checkout/sessions",
    felder: {
      mode: "subscription",
      ui_mode: "elements",
      return_url: `${RUECKKEHR}?session_id={CHECKOUT_SESSION_ID}`,
      "line_items[0][price]": TARIF_PREIS,
      "line_items[0][quantity]": "1",
      "subscription_data[metadata][plan_slug]": "starter",
      ...(kunde ? { customer: kunde } : { "metadata[kauf_ohne_konto]": "1" }),
    },
  });

async function kasseBezahlen(ersatz, kasse) {
  const antwort = await ersatz.hole("/ersatz/kasse-bezahlen", {
    method: "POST",
    headers: { ...ZUGANGS_KOPF, "content-type": "application/json" },
    body: JSON.stringify({ kasse, email: "kaeufer@last.invalid", name: "Max Muster" }),
  });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `die offene Kasse lässt sich bezahlen: ${text}`);
  return JSON.parse(text);
}

const aboAbfrage = (kunde) =>
  `/v1/subscriptions?customer=${encodeURIComponent(kunde)}&status=all&limit=100&expand[]=data.default_payment_method`;

const offeneSitzungen = (kunde) =>
  `/v1/checkout/sessions?customer=${encodeURIComponent(kunde)}&status=open&limit=100`;

async function legeAboAn(ersatz) {
  const kunde = await (await kundeAnlegen(ersatz)).json();
  const kasse = await (await kasseOeffnen(ersatz, kunde.id)).json();
  await kasseBezahlen(ersatz, kasse.id);
  const liste = await stripeJson(ersatz, { pfad: aboAbfrage(kunde.id) });
  const [abo] = liste.data;
  assert.ok(abo, `nach dem Bezahlen hat der Kunde ${kunde.id} ein Abo`);
  return {
    kunde: kunde.id,
    kasse: kasse.id,
    abo: abo.id,
    zahlungsmittel: abo.default_payment_method?.id ?? abo.default_payment_method,
  };
}

const VORGEGEBEN = kennungenVon("vorgegeben");
const ABO_MIT_ALLEM =
  "expand[]=schedule&expand[]=default_payment_method&expand[]=customer.invoice_settings.default_payment_method";

const vorgegebenerBestand = () =>
  starterBestand("vorgegeben", {
    kunden: [
      { id: VORGEGEBEN.kunde, invoice_settings: { default_payment_method: VORGEGEBEN.karte } },
    ],
    abos: [aboVon("vorgegeben", { schedule: VORGEGEBEN.zeitplan })],
    zeitplaene: [
      {
        id: VORGEGEBEN.zeitplan,
        customer: VORGEGEBEN.kunde,
        subscription: VORGEGEBEN.abo,
        phases: [
          { start_date: PERIODE.beginn, end_date: PERIODE.ende, items: [{ price: STARTER.id, quantity: 1 }] },
          { start_date: FOLGEPERIODE.beginn, end_date: FOLGEPERIODE.ende, items: [{ price: PRO.id, quantity: 1 }] },
        ],
      },
    ],
    rechnungen: [rechnungVon("vorgegeben", { status: "open", amount_remaining: 594 })],
  });

async function zeitplanAnlegen(ersatz, name) {
  await legeStripeBestandAn(ersatz, starterBestand(name));
  return stripe(ersatz, {
    methode: "POST",
    pfad: "/v1/subscription_schedules",
    felder: { from_subscription: kennungenVon(name).abo },
  });
}

const einrichtungAnlegen = (ersatz, kunde) =>
  stripe(ersatz, {
    methode: "POST",
    pfad: "/v1/setup_intents",
    felder: { customer: kunde, usage: "off_session", "automatic_payment_methods[enabled]": "true" },
  });

const rechnungsentwurf = (ersatz) =>
  stripe(ersatz, {
    methode: "POST",
    pfad: "/v1/invoices",
    felder: {
      customer: VORGEGEBEN.kunde,
      collection_method: "charge_automatically",
      auto_advance: "false",
      pending_invoice_items_behavior: "exclude",
      "automatic_tax[enabled]": "true",
      "metadata[minutenpaket]": "small",
    },
  });

const AUFRUFE = Object.freeze({
  "POST /v1/customers": (ersatz) => kundeAnlegen(ersatz),
  "POST /v1/customers/{customer}": (ersatz, { kunde }) =>
    stripe(ersatz, {
      methode: "POST",
      pfad: `/v1/customers/${encodeURIComponent(kunde)}`,
      felder: { email: "kaeufer@last.invalid" },
    }),
  "POST /v1/checkout/sessions": async (ersatz) =>
    kasseOeffnen(ersatz, (await (await kundeAnlegen(ersatz)).json()).id),
  "GET /v1/checkout/sessions": (ersatz, { kunde }) =>
    stripe(ersatz, { pfad: offeneSitzungen(kunde) }),
  "GET /v1/checkout/sessions/{session}": (ersatz, { kasse }) =>
    stripe(ersatz, { pfad: `/v1/checkout/sessions/${encodeURIComponent(kasse)}` }),
  "POST /v1/checkout/sessions/{session}": async (ersatz) => {
    const { id } = await (await kasseOeffnen(ersatz)).json();
    return stripe(ersatz, {
      methode: "POST",
      pfad: `/v1/checkout/sessions/${encodeURIComponent(id)}`,
      felder: { "metadata[zustimmung_am]": "2026-12-25T08:00:00.000Z" },
    });
  },
  "POST /v1/checkout/sessions/{session}/expire": async (ersatz) => {
    const { id } = await (await kasseOeffnen(ersatz)).json();
    return stripe(ersatz, {
      methode: "POST",
      pfad: `/v1/checkout/sessions/${encodeURIComponent(id)}/expire`,
      felder: {},
    });
  },
  "GET /v1/subscriptions": (ersatz, { kunde }) => stripe(ersatz, { pfad: aboAbfrage(kunde) }),
  "GET /v1/subscriptions/{subscription_exposed_id}": (ersatz, { abo }) =>
    stripe(ersatz, { pfad: `/v1/subscriptions/${encodeURIComponent(abo)}` }),
  "POST /v1/subscriptions/{subscription_exposed_id}": (ersatz, { abo }) =>
    stripe(ersatz, {
      methode: "POST",
      pfad: `/v1/subscriptions/${encodeURIComponent(abo)}`,
      felder: { cancel_at_period_end: "true" },
    }),
  "POST /v1/subscription_schedules": (ersatz) => zeitplanAnlegen(ersatz, "zeitplan_anlegen"),
  "POST /v1/subscription_schedules/{schedule}": async (ersatz) => {
    const { id } = await (await zeitplanAnlegen(ersatz, "zeitplan_aendern")).json();
    return stripe(ersatz, {
      methode: "POST",
      pfad: `/v1/subscription_schedules/${encodeURIComponent(id)}`,
      felder: {
        end_behavior: "release",
        proration_behavior: "none",
        "default_settings[automatic_tax][enabled]": "true",
        "phases[0][start_date]": String(PERIODE.beginn),
        "phases[0][end_date]": String(PERIODE.ende),
        "phases[0][items][0][price]": STARTER.id,
        "phases[1][duration][interval]": "month",
        "phases[1][proration_behavior]": "none",
        "phases[1][items][0][price]": PRO.id,
      },
    });
  },
  "POST /v1/subscription_schedules/{schedule}/release": (ersatz) =>
    stripe(ersatz, {
      methode: "POST",
      pfad: `/v1/subscription_schedules/${VORGEGEBEN.zeitplan}/release`,
      felder: {},
    }),
  "GET /v1/invoices": (ersatz) =>
    stripe(ersatz, { pfad: `/v1/invoices?customer=${VORGEGEBEN.kunde}&limit=100` }),
  "GET /v1/invoices/{invoice}": (ersatz) =>
    stripe(ersatz, { pfad: `/v1/invoices/${VORGEGEBEN.rechnung}` }),
  "POST /v1/invoices/create_preview": (ersatz) =>
    stripe(ersatz, {
      methode: "POST",
      pfad: "/v1/invoices/create_preview",
      felder: { subscription: VORGEGEBEN.abo },
    }),
  "POST /v1/invoices/{invoice}/void": (ersatz) =>
    stripe(ersatz, {
      methode: "POST",
      pfad: `/v1/invoices/${VORGEGEBEN.rechnung}/void`,
      felder: {},
    }),
  "POST /v1/invoices/{invoice}/pay": async (ersatz) => {
    await legeStripeBestandAn(ersatz, mitEingerichteterKarte("bezahlen", ueberfaelligerBestand("bezahlen")));
    return stripe(ersatz, {
      methode: "POST",
      pfad: `/v1/invoices/${kennungenVon("bezahlen").rechnung}/pay`,
      felder: { payment_method: kennungenVon("bezahlen").neueKarte, off_session: "false" },
    });
  },
  "POST /v1/payment_intents/{intent}/confirm": async (ersatz) => {
    const { rechnung, neueKarte } = kennungenVon("bestaetigen");
    await legeStripeBestandAn(ersatz, mitEingerichteterKarte("bestaetigen", ueberfaelligerBestand("bestaetigen", { zahlungsausgaenge: [{ id: rechnung, zahlung: "klarna_freigabe" }] })));
    await stripe(ersatz, { methode: "POST", pfad: `/v1/invoices/${rechnung}/pay`, felder: { payment_method: neueKarte, off_session: "false" } });
    const { payments } = await (await stripe(ersatz, { pfad: `/v1/invoices/${rechnung}?expand[]=payments.data.payment.payment_intent` })).json();
    const [{ payment }] = payments.data;
    return stripe(ersatz, {
      methode: "POST",
      pfad: `/v1/payment_intents/${payment.payment_intent.id}/confirm`,
      felder: { return_url: "https://kunde.test/app" },
    });
  },
  "POST /v1/invoices": (ersatz) => rechnungsentwurf(ersatz),
  "POST /v1/invoiceitems": async (ersatz) => {
    const { id } = await (await rechnungsentwurf(ersatz)).json();
    return stripe(ersatz, {
      methode: "POST",
      pfad: "/v1/invoiceitems",
      felder: { customer: VORGEGEBEN.kunde, invoice: id, "pricing[price]": STARTER.id },
    });
  },
  "POST /v1/invoices/{invoice}/finalize": async (ersatz) => {
    const { id } = await (await rechnungsentwurf(ersatz)).json();
    return stripe(ersatz, { methode: "POST", pfad: `/v1/invoices/${id}/finalize`, felder: { auto_advance: "false" } });
  },
  "POST /v1/setup_intents": (ersatz, { kunde }) => einrichtungAnlegen(ersatz, kunde),
  "GET /v1/setup_intents/{intent}": async (ersatz, { kunde }) => {
    const { id } = await (await einrichtungAnlegen(ersatz, kunde)).json();
    return stripe(ersatz, { pfad: `/v1/setup_intents/${encodeURIComponent(id)}` });
  },
  "POST /v1/setup_intents/{intent}/confirm": async (ersatz, { kunde, zahlungsmittel }) => {
    const { id } = await (await einrichtungAnlegen(ersatz, kunde)).json();
    return stripe(ersatz, {
      methode: "POST",
      pfad: `/v1/setup_intents/${encodeURIComponent(id)}/confirm`,
      felder: { payment_method: zahlungsmittel },
    });
  },
  "GET /v1/events": (ersatz) =>
    stripe(ersatz, { pfad: `/v1/events?type=${EREIGNIS_ART}&created[gte]=0&limit=100` }),
  "GET /v1/payment_methods/{payment_method}": (ersatz, { zahlungsmittel }) =>
    stripe(ersatz, { pfad: `/v1/payment_methods/${encodeURIComponent(zahlungsmittel)}` }),
  "GET /v1/prices/{price}": (ersatz) =>
    stripe(ersatz, { pfad: `/v1/prices/${encodeURIComponent(TARIF_PREIS)}` }),
});

async function stripeWege(ersatz) {
  const antwort = await ersatz.hole(PFADE_PFAD);
  assert.equal(antwort.status, HTTP_OK, `GET ${PFADE_PFAD} antwortet 200`);
  const wege = (await antwort.json()).filter(
    (eintrag) => eintrag.dienst === DIENST && ohneHilfswege(eintrag),
  );
  assert.ok(wege.length > 0, `GET ${PFADE_PFAD} nennt Wege des Diensts ${DIENST}`);
  return wege;
}

test(
  "ERSATZ-BESCHREIBUNG-STRIPE-1: jeder Stripe-Weg aus GET /ersatz/pfade hat eine Antwortprüfung, jeder Weg mit Antwortprüfung steht in GET /ersatz/pfade, und jeder antwortet so, wie die Beschreibung von Stripe in der Fassung von Hermes es sagt",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const ersatz = await starteErsatz(t);
    const fassung = ladeFassung(DIENST);
    const kontext = await legeAboAn(ersatz);
    await legeStripeBestandAn(ersatz, vorgegebenerBestand());
    const wege = await stripeWege(ersatz);
    const beantwortet = new Set(wege.map(schluesselVon));
    const befunde = Object.keys(AUFRUFE)
      .filter((schluessel) => !beantwortet.has(schluessel))
      .map((schluessel) => `${DIENST} ${schluessel}: Weg fehlt in GET ${PFADE_PFAD} des Ersatz`);
    for (const eintrag of wege) {
      const aufruf = AUFRUFE[schluesselVon(eintrag)];
      if (!aufruf) {
        befunde.push(`${DIENST} ${schluesselVon(eintrag)}: keine Antwortprüfung`);
        continue;
      }
      befunde.push(
        ...pruefeAntwort({
          fassung,
          methode: eintrag.methode,
          vorlage: eintrag.vorlage,
          ...(await antwortVon(await aufruf(ersatz, kontext))),
        }),
      );
    }
    assert.deepEqual(
      befunde,
      [],
      `Abweichungen von der Stripe-Beschreibung ${fassung.info.version}:\n${beschreibeBefunde(befunde)}`,
    );
  },
);

for (const [art, schema] of [
  ["checkout.session.completed", "checkout.session"],
  ["customer.subscription.created", "subscription"],
  ["invoice.paid", "invoice"],
]) {
  test(
    `ERSATZ-BESCHREIBUNG-STRIPE-2: die Meldung ${art} an Hermes erfüllt das Schema event und ihr data.object das Schema ${schema}`,
    { timeout: ZEITGRENZE_MS },
    async (t) => {
      const empfaenger = await starteEmpfaenger(t, (meldung, antwort) =>
        antworteMit(antwort, HTTP_OK, { received: true }),
      );
      const ersatz = await starteErsatz(t, { HERMES_ADRESSE: empfaenger.url });
      const fassung = ladeFassung(DIENST);
      await legeAboAn(ersatz);
      await alleStripeMeldungenZugestellt(ersatz);
      const ereignis = empfaenger.meldungen().map(({ daten }) => daten).find(({ type }) => type === art);
      assert.ok(ereignis, `nach dem Kauf bekommt Hermes die Meldung ${art}, bekam nur: ${empfaenger.meldungen().map(({ daten }) => daten.type).join(", ")}`);
      const weg = `Meldung ${art}`;
      const befunde = [
        ...pruefeWert({ fassung, schemaTeile: EREIGNIS_SCHEMA, wert: ereignis, weg }),
        ...pruefeWert({
          fassung,
          schemaTeile: ["components", "schemas", schema],
          wert: ereignis.data?.object,
          weg: `${weg} data.object`,
        }).map((befund) => ({ ...befund, zeiger: `/data/object${befund.zeiger}` })),
      ];
      assert.deepEqual(
        befunde,
        [],
        `Abweichungen vom Ereignisschema der Stripe-Beschreibung:\n${beschreibeBefunde(befunde)}`,
      );
    },
  );
}

test(
  "ERSATZ-BESCHREIBUNG-STRIPE-3: eine Kasse auf der eigenen Seite erfüllt offen und ohne Kunden bezahlt das Schema checkout.session, und ihr Kunde und ihr Abo erfüllen die Beschreibung",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const ersatz = await starteErsatz(t);
    const fassung = ladeFassung(DIENST);
    const offen = await antwortVon(await kasseOeffnen(ersatz));
    const befunde = pruefeAntwort({
      fassung,
      methode: "POST",
      vorlage: "/v1/checkout/sessions",
      ...offen,
    });
    const bezahlt = await kasseBezahlen(ersatz, JSON.parse(offen.text).id);
    befunde.push(
      ...pruefeWert({ fassung, schemaTeile: SITZUNG_SCHEMA, wert: bezahlt, weg: "bezahlte Kasse" }),
      ...pruefeAntwort({
        fassung,
        methode: "GET",
        vorlage: "/v1/subscriptions",
        ...(await antwortVon(await stripe(ersatz, { pfad: aboAbfrage(bezahlt.customer) }))),
      }),
      ...pruefeAntwort({
        fassung,
        methode: "POST",
        vorlage: "/v1/customers/{customer}",
        ...(await antwortVon(
          await AUFRUFE["POST /v1/customers/{customer}"](ersatz, { kunde: bezahlt.customer }),
        )),
      }),
    );
    assert.deepEqual(
      befunde,
      [],
      `Abweichungen von der Stripe-Beschreibung:\n${beschreibeBefunde(befunde)}`,
    );
  },
);

test(
  "Ein vorgegebenes Abo mit Zeitplan, Zahlungsmittel und Kunde sieht aus wie von Stripe, einzeln und in der Liste, mit und ohne expand",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const ersatz = await starteErsatz(t);
    await legeStripeBestandAn(ersatz, vorgegebenerBestand());
    const fassung = ladeFassung(DIENST);
    const einzeln = "/v1/subscriptions/{subscription_exposed_id}";
    const befunde = [];
    for (const [vorlage, pfad] of [
      [einzeln, `/v1/subscriptions/${VORGEGEBEN.abo}`],
      [einzeln, `/v1/subscriptions/${VORGEGEBEN.abo}?${ABO_MIT_ALLEM}`],
      ["/v1/subscriptions", `${aboAbfrage(VORGEGEBEN.kunde)}&expand[]=data.customer`],
    ]) {
      const antwort = await antwortVon(await stripe(ersatz, { pfad }));
      assert.equal(antwort.status, HTTP_OK, `GET ${pfad} antwortet 200, bekam: ${antwort.text}`);
      befunde.push(...pruefeAntwort({ fassung, methode: "GET", vorlage, ...antwort }));
    }
    assert.deepEqual(
      befunde,
      [],
      `Abweichungen von der Stripe-Beschreibung:\n${beschreibeBefunde(befunde)}`,
    );
  },
);

test(
  "Die Vorschau eines Tarifwechsels sieht aus wie von Stripe, auch ihre Zeilen",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const ersatz = await starteErsatz(t);
    await legeStripeBestandAn(
      ersatz,
      starterBestand("vorgegeben", { wechselvorschauen: [wechselvorschauVon("vorgegeben")] }),
    );
    const { items } = await stripeJson(ersatz, { pfad: `/v1/subscriptions/${VORGEGEBEN.abo}` });
    const vorlage = "/v1/invoices/create_preview";
    const antwort = await antwortVon(
      await stripe(ersatz, {
        methode: "POST",
        pfad: vorlage,
        felder: {
          subscription: VORGEGEBEN.abo,
          "subscription_details[items][0][id]": items.data[0].id,
          "subscription_details[items][0][price]": PRO.id,
          "subscription_details[billing_cycle_anchor]": "now",
          "subscription_details[proration_behavior]": "none",
          "invoice_items[0][unit_amount]": "-100",
          "invoice_items[0][currency]": "eur",
          "invoice_items[0][tax_behavior]": "inclusive",
          "invoice_items[0][discountable]": "false",
        },
      }),
    );
    assert.equal(antwort.status, HTTP_OK, `die Vorschau antwortet 200, bekam: ${antwort.text}`);
    const befunde = pruefeAntwort({ fassung: ladeFassung(DIENST), methode: "POST", vorlage, ...antwort });
    assert.deepEqual(
      befunde,
      [],
      `Abweichungen von der Stripe-Beschreibung:\n${beschreibeBefunde(befunde)}`,
    );
  },
);

test(
  "Ein Tarifwechsel, für den die Bank eine Freigabe verlangt, sieht aus wie von Stripe: das Abo mit dem wartenden Wechsel und die Rechnung mit ihrer Zahlung",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const ersatz = await starteErsatz(t);
    await legeStripeBestandAn(
      ersatz,
      starterBestand("vorgegeben", { wechselvorschauen: [wechselvorschauVon("vorgegeben", { zahlung: "freigabe" })] }),
    );
    const aboPfad = `/v1/subscriptions/${VORGEGEBEN.abo}`;
    const { items } = await stripeJson(ersatz, { pfad: aboPfad });
    const umgestellt = await antwortVon(
      await stripe(ersatz, {
        methode: "POST",
        pfad: aboPfad,
        felder: {
          "items[0][id]": items.data[0].id,
          "items[0][price]": PRO.id,
          billing_cycle_anchor: "now",
          proration_behavior: "none",
          payment_behavior: "pending_if_incomplete",
        },
      }),
    );
    assert.equal(umgestellt.status, HTTP_OK, `der Tarifwechsel antwortet 200, bekam: ${umgestellt.text}`);
    const { latest_invoice: rechnung } = JSON.parse(umgestellt.text);
    const fassung = ladeFassung(DIENST);
    const befunde = [
      ...pruefeAntwort({ fassung, methode: "POST", vorlage: "/v1/subscriptions/{subscription_exposed_id}", ...umgestellt }),
      ...pruefeAntwort({
        fassung,
        methode: "GET",
        vorlage: "/v1/invoices/{invoice}",
        ...(await antwortVon(
          await stripe(ersatz, { pfad: `/v1/invoices/${rechnung}?expand[]=payments.data.payment.payment_intent` }),
        )),
      }),
    ];
    assert.deepEqual(
      befunde,
      [],
      `Abweichungen von der Stripe-Beschreibung:\n${beschreibeBefunde(befunde)}`,
    );
  },
);
