import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";

import { postgresVorhanden, starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/echtes-postgres.js";
import {
  ERSATZ_OIDC_CLIENT_GEHEIMNIS,
  ERSATZ_STRIPE_TESTGEHEIMNIS,
  ERSATZ_ZUGANG_FALSCH,
  ERSATZ_ZUGANG_TESTWERT,
  WEB_SITZUNGS_GEHEIMNIS,
} from "../gemeinsam/erfundene-geheimnisse.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { PLAN_PRICE_BOOT_ENV } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { antworteMit, ersatzStartEndet, legeVieleAn, starteDurchleitung, starteEmpfaenger, starteErsatz, ZUGANGS_KOPF } from "./ersatz-starten.js";

const ZEITGRENZE_MS = 60_000;
const HERMES_ZEITGRENZE_MS = 180_000;
const BESTAND_ZEITGRENZE_MS = 180_000;
const KUNDEN_ZWEITE_STUFE = 10_000;
const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
const HTTP_UNGUELTIG = 400;
const HTTP_NICHT_BERECHTIGT = 401;
const HTTP_GESPERRT = 403;

const GEHEIMNIS_NAME = "ERSATZ_STRIPE_GEHEIMNIS";
const KUNDEN_PFAD = "/v1/customers";
const CHECKOUT_PFAD = "/v1/checkout/sessions";
const ABO_PFAD = "/v1/subscriptions";
const EREIGNIS_PFAD = "/v1/events";
const PORTAL_PFAD = "/v1/billing_portal/sessions";
const ZAHLUNGSMITTEL_PFAD = "/v1/payment_methods";
const PREIS_PFAD = "/v1/prices";
const STRIPE_MELDUNG_PFAD = "/webhooks/stripe";
const CHECKOUT_EREIGNIS = "checkout.session.completed";
const TARIF = "starter";
const TARIF_PREIS = PLAN_PRICE_BOOT_ENV.STRIPE_STARTER_PRICE_ID;
const EINRICHTUNG_PREIS = "price_test_einrichtung_ersatz";
const MANDANT = "mandant_ersatz_zahlung";
const RUECKKEHR = "https://agent.test/rueckkehr";
const SIGNATUR_FORM = /^t=(\d+),v1=([0-9a-f]{64})$/;

const formular = (felder) => new URLSearchParams(felder);

function stripe(ersatz, { methode = "GET", pfad, felder, kopf = ZUGANGS_KOPF }) {
  const mitKoerper = felder ? { body: formular(felder), headers: { ...kopf, "content-type": "application/x-www-form-urlencoded" } } : { headers: kopf };
  return ersatz.hole(pfad, { method: methode, ...mitKoerper });
}

async function stripeJson(ersatz, anfrage) {
  const antwort = await stripe(ersatz, anfrage);
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `${anfrage.methode ?? "GET"} ${anfrage.pfad} mit Zugang soll 200 antworten, war ${antwort.status}: ${text.slice(0, 200)}`);
  return JSON.parse(text);
}

const legeKundeAn = (ersatz) => stripeJson(ersatz, { methode: "POST", pfad: KUNDEN_PFAD, felder: { "metadata[tenant_ref]": MANDANT } });

const CHECKOUT_FELDER = (kunde) => ({
  mode: "subscription",
  customer: kunde,
  success_url: `${RUECKKEHR}?session_id={CHECKOUT_SESSION_ID}&plan=${TARIF}`,
  cancel_url: `${RUECKKEHR}?abgebrochen=1`,
  "line_items[0][price]": TARIF_PREIS,
  "line_items[0][quantity]": "1",
  "line_items[1][price]": EINRICHTUNG_PREIS,
  "line_items[1][quantity]": "1",
  payment_method_collection: "always",
  "metadata[tenant_ref]": MANDANT,
  "subscription_data[metadata][tenant_ref]": MANDANT,
  "subscription_data[metadata][plan_slug]": TARIF,
  "subscription_data[metadata][sprache]": "de",
  locale: "de",
});

const starteCheckout = (ersatz, kunde) => stripeJson(ersatz, { methode: "POST", pfad: CHECKOUT_PFAD, felder: CHECKOUT_FELDER(kunde) });

const aboAbfrage = (kunde) => `${ABO_PFAD}?customer=${encodeURIComponent(kunde)}&status=all&limit=100&expand[]=data.default_payment_method`;

const istGanzeZahl = (wert) => Number.isInteger(wert);
const kundeIm = (ereignis) => ereignis?.data?.object?.customer;
const erstePosition = (abo) => abo.items?.data?.[0];
const preisDes = (abo) => erstePosition(abo)?.price;

function periodeDes(abo) {
  const posten = erstePosition(abo);
  return { beginn: posten?.current_period_start ?? abo.current_period_start, ende: posten?.current_period_end ?? abo.current_period_end };
}

function pruefeAbo(abo) {
  assert.equal(typeof abo.id, "string", "das Abo hat eine Kennung");
  assert.equal(abo.status, "active", "das Abo ist active");
  assert.equal(preisDes(abo)?.id, TARIF_PREIS, "items.data[0].price.id ist der Preis aus line_items[0][price]");
  assert.equal(abo.metadata?.plan_slug, TARIF, "metadata kommt aus subscription_data[metadata]");
  assert.equal(abo.metadata?.tenant_ref, MANDANT, "metadata kommt aus subscription_data[metadata]");
  const periode = periodeDes(abo);
  assert.ok(istGanzeZahl(periode.beginn) && istGanzeZahl(periode.ende) && periode.ende > periode.beginn, `das Abo hat current_period_start vor current_period_end, war ${JSON.stringify(periode)}`);
  assert.equal(typeof abo.default_payment_method?.id, "string", "default_payment_method ist ein Objekt mit id");
  assert.equal(abo.default_payment_method.type, "card", "default_payment_method hat type: card");
}

test("ERSATZ-STRIPE-1: ohne ERSATZ_STRIPE_GEHEIMNIS endet npm run ersatz mit Exit-Code 1 und nennt nur den Namen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { code, ausgabe } = await ersatzStartEndet(t, { [GEHEIMNIS_NAME]: undefined });
  assert.equal(code, 1, `ohne ${GEHEIMNIS_NAME} soll npm run ersatz mit Exit-Code 1 enden. Ausgabe:\n${ausgabe}`);
  assert.ok(ausgabe.includes(GEHEIMNIS_NAME), `die Ausgabe soll den Namen ${GEHEIMNIS_NAME} nennen. Ausgabe:\n${ausgabe}`);
  assert.ok(!ausgabe.includes(ERSATZ_ZUGANG_TESTWERT), "die Ausgabe nennt keinen Zugangswert");
});

test("ERSATZ-STRIPE-2: Stripe-Pfade ohne Zugang oder mit falschem Zugang antworten 401 und lösen keine Meldung an Hermes aus", { timeout: ZEITGRENZE_MS }, async (t) => {
  const empfaenger = await starteEmpfaenger(t, (meldung, antwort) => antworteMit(antwort, HTTP_OK, { received: true }));
  const ersatz = await starteErsatz(t, { HERMES_ADRESSE: empfaenger.url });
  const ohneZugang = [{}, { authorization: `Bearer ${ERSATZ_ZUGANG_FALSCH}` }];
  for (const kopf of ohneZugang) {
    const art = kopf.authorization ? "mit falschem Zugang" : "ohne Zugang";
    const kunde = await stripe(ersatz, { methode: "POST", pfad: KUNDEN_PFAD, felder: { "metadata[tenant_ref]": MANDANT }, kopf });
    await kunde.arrayBuffer();
    assert.equal(kunde.status, HTTP_NICHT_BERECHTIGT, `POST ${KUNDEN_PFAD} ${art} soll 401 antworten`);
    const checkout = await stripe(ersatz, { methode: "POST", pfad: CHECKOUT_PFAD, felder: CHECKOUT_FELDER("cus_fremd"), kopf });
    await checkout.arrayBuffer();
    assert.equal(checkout.status, HTTP_NICHT_BERECHTIGT, `POST ${CHECKOUT_PFAD} ${art} soll 401 antworten`);
    const ereignisse = await stripe(ersatz, { pfad: EREIGNIS_PFAD, kopf });
    await ereignisse.arrayBuffer();
    assert.equal(ereignisse.status, HTTP_NICHT_BERECHTIGT, `GET ${EREIGNIS_PFAD} ${art} soll 401 antworten`);
  }
  const { id: kunde } = await legeKundeAn(ersatz);
  await starteCheckout(ersatz, kunde);
  await warteBis(t, { quellen: [empfaenger.quelle] }, () => empfaenger.meldungen().find((meldung) => meldung.pfad === STRIPE_MELDUNG_PFAD));
  const stripeMeldungen = empfaenger.meldungen().filter((meldung) => meldung.pfad === STRIPE_MELDUNG_PFAD);
  assert.equal(stripeMeldungen.length, 1, "an Hermes geht nur die Meldung des Checkouts mit gültigem Zugang");
  assert.equal(kundeIm(stripeMeldungen[0].daten), kunde, "die einzige Meldung gehört zum Kunden des Checkouts mit Zugang");
});

test("ERSATZ-STRIPE-3: Kunde, Checkout-Sitzung, Abo und Zahlungsmittel antworten im Format, das Hermes liest", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const kunde = await legeKundeAn(ersatz);
  assert.equal(typeof kunde.id, "string", "POST /v1/customers liefert die Kennung id");
  assert.ok(kunde.id.length > 0, "die Kundenkennung ist nicht leer");

  const sitzung = await starteCheckout(ersatz, kunde.id);
  for (const feld of ["id", "url"]) {
    assert.equal(typeof sitzung[feld], "string", `POST ${CHECKOUT_PFAD} liefert ${feld}`);
    assert.ok(sitzung[feld].length > 0, `${feld} der Checkout-Sitzung ist nicht leer`);
  }

  const liste = await stripeJson(ersatz, { pfad: aboAbfrage(kunde.id) });
  assert.equal(liste.has_more, false, "die Abo-Liste hat has_more: false");
  assert.equal(liste.data?.length, 1, "nach dem Checkout hat der Kunde genau ein Abo");
  const [abo] = liste.data;
  pruefeAbo(abo);

  const einzeln = await stripeJson(ersatz, { pfad: `${ABO_PFAD}/${encodeURIComponent(abo.id)}` });
  assert.equal(einzeln.status, "active", `GET ${ABO_PFAD}/{id} liefert den Status`);
  assert.equal(einzeln.metadata?.plan_slug, TARIF, `GET ${ABO_PFAD}/{id} liefert metadata.plan_slug`);
  assert.equal(einzeln.cancel_at_period_end, false, `GET ${ABO_PFAD}/{id} liefert cancel_at_period_end als Wahrheitswert`);

  const zahlungsmittel = await stripeJson(ersatz, { pfad: `${ZAHLUNGSMITTEL_PFAD}/${encodeURIComponent(abo.default_payment_method.id)}` });
  assert.equal(zahlungsmittel.type, "card", `GET ${ZAHLUNGSMITTEL_PFAD}/{id} liefert type: card`);
  assert.deepEqual((await ersatz.status()).unbekanntePfade, [], "keiner der Stripe-Pfade zählt als unbekannt");
});

test("ERSATZ-STRIPE-4: Preis und Kundenportal antworten im Format, das Hermes liest", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const preis = await stripeJson(ersatz, { pfad: `${PREIS_PFAD}/${TARIF_PREIS}` });
  assert.ok(istGanzeZahl(preis.unit_amount), `GET ${PREIS_PFAD}/{id} liefert unit_amount als ganze Zahl, war ${JSON.stringify(preis.unit_amount)}`);
  assert.equal(typeof preis.currency, "string", `GET ${PREIS_PFAD}/{id} liefert currency`);

  const { id: kunde } = await legeKundeAn(ersatz);
  const portal = await stripeJson(ersatz, { methode: "POST", pfad: PORTAL_PFAD, felder: { customer: kunde, return_url: RUECKKEHR } });
  assert.equal(typeof portal.url, "string", `POST ${PORTAL_PFAD} liefert url`);
  assert.ok(portal.url.length > 0, "die Portal-Adresse ist nicht leer");
});

function signaturPasst(meldung) {
  const kopf = meldung.kopf["stripe-signature"] ?? "";
  const teile = SIGNATUR_FORM.exec(kopf);
  if (!teile) return { form: false, kopf };
  const [, zeit, signatur] = teile;
  const erwartet = createHmac("sha256", ERSATZ_STRIPE_TESTGEHEIMNIS).update(`${zeit}.${meldung.roh}`).digest("hex");
  return { form: true, kopf, gleich: signatur === erwartet };
}

function pruefeMeldung(meldung, kunde) {
  assert.equal(meldung.methode, "POST", "die Meldung an /webhooks/stripe ist ein POST");
  const signatur = signaturPasst(meldung);
  assert.ok(signatur.form, `der Kopf Stripe-Signature hat die Form t=<s>,v1=<HMAC-SHA256>, war ${JSON.stringify(signatur.kopf)}`);
  assert.ok(signatur.gleich, "v1 ist HMAC-SHA256 über \"<t>.<roh>\" mit ERSATZ_STRIPE_GEHEIMNIS");
  assert.equal(meldung.daten?.type, CHECKOUT_EREIGNIS, `die Meldung ist ${CHECKOUT_EREIGNIS}`);
  assert.equal(kundeIm(meldung.daten), kunde, "data.object.customer ist der Kunde der Checkout-Sitzung");
  assert.equal(typeof meldung.daten?.id, "string", "das Ereignis hat eine Kennung");
}

test("ERSATZ-STRIPE-5: nach POST /v1/checkout/sessions geht checkout.session.completed signiert an /webhooks/stripe, das Abo steht schon, und /v1/events liefert das Ereignis", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ziel = { ersatz: null, kunde: null };
  const aboBeiMeldung = [];
  const empfaenger = await starteEmpfaenger(t, (meldung, antwort) => {
    if (meldung.pfad !== STRIPE_MELDUNG_PFAD) return antworteMit(antwort, HTTP_OK);
    const abos = stripeJson(ziel.ersatz, { pfad: aboAbfrage(kundeIm(meldung.daten) ?? "") });
    aboBeiMeldung.push(abos);
    return abos.then(
      () => antworteMit(antwort, HTTP_OK, { received: true }),
      () => antworteMit(antwort, HTTP_OK, { received: true }),
    );
  });
  ziel.ersatz = await starteErsatz(t, { HERMES_ADRESSE: empfaenger.url });
  const { id: kunde } = await legeKundeAn(ziel.ersatz);
  await starteCheckout(ziel.ersatz, kunde);
  const meldung = await warteBis(t, { quellen: [empfaenger.quelle] }, () => empfaenger.meldungen().find((eintrag) => eintrag.pfad === STRIPE_MELDUNG_PFAD));

  pruefeMeldung(meldung, kunde);

  const [abosZurMeldung] = await Promise.all(aboBeiMeldung);
  assert.equal(abosZurMeldung.data?.[0]?.status, "active", "beim Eintreffen der Meldung steht das aktive Abo des Kunden schon");

  const ereignisse = await stripeJson(ziel.ersatz, { pfad: `${EREIGNIS_PFAD}?created[gte]=0&limit=100` });
  assert.equal(ereignisse.has_more, false, `GET ${EREIGNIS_PFAD} hat has_more: false`);
  const gleichesEreignis = (ereignisse.data ?? []).find((eintrag) => eintrag.id === meldung.daten.id);
  assert.ok(gleichesEreignis, `GET ${EREIGNIS_PFAD} liefert das gemeldete Ereignis ${meldung.daten.id}`);
  assert.equal(gleichesEreignis.type, CHECKOUT_EREIGNIS, `das Ereignis in ${EREIGNIS_PFAD} ist ${CHECKOUT_EREIGNIS}`);
  assert.equal(kundeIm(gleichesEreignis), kunde, `das Ereignis in ${EREIGNIS_PFAD} trägt den Kunden der Sitzung`);
});

async function legeKundeMitAboAn(ersatz) {
  const { id: kunde } = await legeKundeAn(ersatz);
  await starteCheckout(ersatz, kunde);
  return kunde;
}

test("ERSATZ-STRIPE-7: haben schon 10000 Kunden ein Abo, bekommt auch der naechste nach dem Checkout ein aktives Abo, und das des ersten Kunden bleibt bestehen", { timeout: BESTAND_ZEITGRENZE_MS }, async (t) => {
  const empfaenger = await starteEmpfaenger(t, (meldung, antwort) => antworteMit(antwort, HTTP_OK, { received: true }));
  const ersatz = await starteErsatz(t, { HERMES_ADRESSE: empfaenger.url });
  const kunden = [];
  await legeVieleAn(KUNDEN_ZWEITE_STUFE, async (kunde) => {
    kunden[kunde] = await legeKundeMitAboAn(ersatz);
  });

  kunden[KUNDEN_ZWEITE_STUFE] = await legeKundeMitAboAn(ersatz);

  for (const stelle of [0, KUNDEN_ZWEITE_STUFE]) {
    const { data: abos } = await stripeJson(ersatz, { pfad: aboAbfrage(kunden[stelle]) });
    assert.equal(abos.length, 1, `Kunde ${stelle + 1} hat genau ein Abo`);
    pruefeAbo(abos[0]);
    const zahlungsmittel = await stripeJson(ersatz, { pfad: `${ZAHLUNGSMITTEL_PFAD}/${encodeURIComponent(abos[0].default_payment_method.id)}` });
    assert.equal(zahlungsmittel.type, "card", `die Karte von Kunde ${stelle + 1} ist abrufbar`);
  }
});

const BEZAHLEN_PFAD = "/ersatz/kasse-bezahlen";
const KAEUFER = Object.freeze({ email: "kaeufer@last.invalid", name: "Max Muster" });

const oeffneKasse = (ersatz, kunde) =>
  stripeJson(ersatz, {
    methode: "POST",
    pfad: CHECKOUT_PFAD,
    felder: {
      mode: "subscription",
      ui_mode: "elements",
      return_url: `${RUECKKEHR}?session_id={CHECKOUT_SESSION_ID}`,
      "line_items[0][price]": TARIF_PREIS,
      "line_items[0][quantity]": "1",
      "line_items[1][price]": EINRICHTUNG_PREIS,
      "line_items[1][quantity]": "1",
      "subscription_data[metadata][plan_slug]": TARIF,
      ...(kunde ? { customer: kunde } : { "metadata[kauf_ohne_konto]": "1" }),
    },
  });

async function bezahle(ersatz, angaben) {
  const antwort = await ersatz.hole(BEZAHLEN_PFAD, { method: "POST", headers: { ...ZUGANGS_KOPF, "content-type": "application/json" }, body: JSON.stringify(angaben) });
  return { status: antwort.status, sitzung: JSON.parse(await antwort.text()) };
}

const kasseLesen = (ersatz, id) => stripeJson(ersatz, { pfad: `${CHECKOUT_PFAD}/${encodeURIComponent(id)}` });
const gemeldet = async (ersatz) => (await stripeJson(ersatz, { pfad: `${EREIGNIS_PFAD}?created[gte]=0&limit=100` })).data;
const abosVon = async (ersatz, kunde) => (await stripeJson(ersatz, { pfad: aboAbfrage(kunde) })).data;

test("ERSATZ-STRIPE-8: eine Kasse auf der eigenen Seite bleibt ohne Kunden offen, bis der Käufer bezahlt. Erst dann entstehen Kunde, Abo und Meldung, und zwar einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  const empfaenger = await starteEmpfaenger(t, (meldung, antwort) => antworteMit(antwort, HTTP_OK, { received: true }));
  const ersatz = await starteErsatz(t, { HERMES_ADRESSE: empfaenger.url });
  const kasse = await oeffneKasse(ersatz);
  assert.ok(typeof kasse.client_secret === "string" && kasse.client_secret.length > 0, "der Browser bekommt ein client_secret");

  const vermerkt = await stripeJson(ersatz, { methode: "POST", pfad: `${CHECKOUT_PFAD}/${encodeURIComponent(kasse.id)}`, felder: { "metadata[zustimmung_am]": "2026-12-25T08:00:00.000Z" } });
  const metadata = { kauf_ohne_konto: "1", zustimmung_am: "2026-12-25T08:00:00.000Z" };
  assert.deepEqual(vermerkt.metadata, metadata, "neue Metadaten kommen zu den vorhandenen dazu");
  assert.equal((await bezahle(ersatz, { kasse: kasse.id, name: KAEUFER.name })).status, HTTP_UNGUELTIG, "ohne E-Mail nimmt der Ersatz die Zahlung ohne Kunden nicht an");
  const { status, payment_status: zahlung, customer } = await kasseLesen(ersatz, kasse.id);
  assert.deepEqual({ status, zahlung, customer }, { status: "open", zahlung: "unpaid", customer: null }, "vor dem Bezahlen ist die Kasse offen und hat keinen Kunden");
  assert.deepEqual(await gemeldet(ersatz), [], "vor dem Bezahlen gibt es nichts zu melden");

  assert.equal((await bezahle(ersatz, { kasse: kasse.id, ...KAEUFER })).status, HTTP_OK, "der Käufer bezahlt");
  const bezahlt = await kasseLesen(ersatz, kasse.id);
  assert.deepEqual({ status: bezahlt.status, zahlung: bezahlt.payment_status, metadata: bezahlt.metadata }, { status: "complete", zahlung: "paid", metadata });
  assert.deepEqual({ email: bezahlt.customer_details?.email, name: bezahlt.customer_details?.name }, KAEUFER, "die Kasse nennt den Käufer");
  assert.match(String(bezahlt.customer), /^cus_/, "beim Bezahlen entsteht der Kunde");
  const abgeschlossen = await stripeJson(ersatz, { pfad: `${CHECKOUT_PFAD}?customer=${encodeURIComponent(bezahlt.customer)}&status=complete&limit=100` });
  assert.deepEqual(abgeschlossen.data.map((eine) => eine.id), [kasse.id], "die Kasse ist über den neuen Kunden zu finden");

  assert.equal((await bezahle(ersatz, { kasse: kasse.id, ...KAEUFER })).status, HTTP_UNGUELTIG, "eine bezahlte Kasse lässt sich nicht noch einmal bezahlen");
  const abos = await abosVon(ersatz, bezahlt.customer);
  assert.deepEqual(
    abos.map((abo) => ({ id: abo.id, status: abo.status, preis: preisDes(abo)?.id, tarif: abo.metadata?.plan_slug })),
    [{ id: bezahlt.subscription, status: "active", preis: TARIF_PREIS, tarif: TARIF }],
    "der Käufer hat genau ein Abo mit dem Tarif der Kasse",
  );

  const meldung = await warteBis(t, { quellen: [empfaenger.quelle] }, () => empfaenger.meldungen().find((eintrag) => eintrag.pfad === STRIPE_MELDUNG_PFAD));
  pruefeMeldung(meldung, bezahlt.customer);
  assert.deepEqual((await gemeldet(ersatz)).map((ereignis) => ereignis.id), [meldung.daten.id], "der Kauf ist genau einmal gemeldet");
});

test("ERSATZ-STRIPE-9: ein bekannter Kunde bezahlt die Kasse auf der eigenen Seite als derselbe Kunde, und eine ungültig gemachte Kasse nimmt kein Geld an", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const { id: kunde } = await legeKundeAn(ersatz);
  const verworfen = await oeffneKasse(ersatz, kunde);
  assert.deepEqual(await abosVon(ersatz, kunde), [], "das Öffnen allein ergibt kein Abo");
  const offene = await stripeJson(ersatz, { pfad: `${CHECKOUT_PFAD}?customer=${encodeURIComponent(kunde)}&status=open&limit=100` });
  assert.deepEqual(offene.data.map((eine) => eine.id), [verworfen.id], "die offene Kasse steht beim Kunden");

  await stripeJson(ersatz, { methode: "POST", pfad: `${CHECKOUT_PFAD}/${encodeURIComponent(verworfen.id)}/expire`, felder: {} });
  assert.equal((await bezahle(ersatz, { kasse: verworfen.id, ...KAEUFER })).status, HTTP_UNGUELTIG, "eine ungültige Kasse lässt sich nicht bezahlen");
  assert.deepEqual(await abosVon(ersatz, kunde), [], "aus der ungültigen Kasse entsteht kein Abo");

  const kasse = await oeffneKasse(ersatz, kunde);
  const { status, sitzung } = await bezahle(ersatz, { kasse: kasse.id, ...KAEUFER });
  assert.deepEqual({ status, kunde: sitzung.customer }, { status: HTTP_OK, kunde }, "der Kunde bleibt derselbe");
  assert.deepEqual((await abosVon(ersatz, kunde)).map((abo) => abo.id), [sitzung.subscription], "der Kunde hat genau das Abo dieser Kasse");
});

const CLIENT_ID = "client_ersatz_zahlung";
const KUNDEN_MAIL = "kundin.zahlung@last.invalid";
const SITZUNGS_COOKIE = "__Host-session";
const ZUSTAND_PFAD = "/api/self-service/state";
const BILLING_STATUS_PFAD = "/api/self-service/billing/status";
const CHECKOUT_START_PFAD = "/api/self-service/billing/setup-checkout";
const KARTE = "card";
const MANDANT_MIT_KUNDE_SQL = "SELECT kyc_level FROM tenant WHERE stripe_customer_id IS NOT NULL";

function hermesUmgebung(ersatz) {
  return {
    MULTI_TENANT: "true",
    SELF_SERVICE_ENABLED: "true",
    SESSION_SECRET: WEB_SITZUNGS_GEHEIMNIS,
    OIDC_CLIENT_ID: CLIENT_ID,
    OIDC_CLIENT_SECRET: ERSATZ_OIDC_CLIENT_GEHEIMNIS,
    WORKOS_API_BASE: ersatz.url,
    DEV_LOGIN_ENABLED: "false",
    STRIPE_API_BASE: ersatz.url,
    STRIPE_SECRET_KEY: ERSATZ_ZUGANG_TESTWERT,
    STRIPE_WEBHOOK_SECRET: ERSATZ_STRIPE_TESTGEHEIMNIS,
    ...PLAN_PRICE_BOOT_ENV,
    STRIPE_NUMBER_SETUP_PRICE_ID: EINRICHTUNG_PREIS,
    TELNYX_API_BASE: ersatz.url,
    TELNYX_API_KEY: ERSATZ_ZUGANG_TESTWERT,
  };
}

const cookiePaare = (antwort) => antwort.headers.getSetCookie().map((eintrag) => eintrag.split(";")[0]);

async function meldeBeiHermesAn(hermes) {
  const start = await hermes("/auth/login");
  await start.arrayBuffer();
  assert.equal(start.status, HTTP_WEITERLEITUNG, "der Login-Eingang von Hermes leitet zum WorkOS-Ersatz weiter");
  const zumErsatz = new URL(start.headers.get("location"));
  zumErsatz.searchParams.set("login_hint", KUNDEN_MAIL);
  const vomErsatz = await abrufMitFrist(zumErsatz, { redirect: "manual" });
  await vomErsatz.arrayBuffer();
  assert.equal(vomErsatz.status, HTTP_WEITERLEITUNG, "der Ersatz leitet sofort zurück zu Hermes");
  const zurueck = new URL(vomErsatz.headers.get("location"));
  const rueckruf = await hermes(`${zurueck.pathname}${zurueck.search}`, { headers: { cookie: cookiePaare(start).join("; ") } });
  await rueckruf.arrayBuffer();
  const sitzung = cookiePaare(rueckruf).find((paar) => paar.startsWith(`${SITZUNGS_COOKIE}=`) && paar.length > SITZUNGS_COOKIE.length + 1);
  assert.ok(sitzung, "nach der Rückleitung ist das Sitzungs-Cookie gesetzt");
  return sitzung;
}

function verwaltungsAdresse(rollenAdresse) {
  const adresse = new URL(process.env[POSTGRES_VARIABLE]);
  adresse.pathname = new URL(rollenAdresse).pathname;
  return adresse.href;
}

async function statusVon(hermes, pfad, sitzung) {
  const antwort = await hermes(pfad, { headers: { cookie: sitzung } });
  const text = await antwort.text();
  return { status: antwort.status, text };
}

test("ERSATZ-STRIPE-6: Hermes mit STRIPE_API_BASE auf dem Ersatz nimmt die Checkout-Meldung mit 200 an, der Mandant ist danach aktiv mit Karte und Tarif, und state antwortet 200 statt 403", { timeout: HERMES_ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const durchleitung = await starteDurchleitung(t);
  const ersatz = await starteErsatz(t, { HERMES_ADRESSE: durchleitung.url });
  const db = await echteDatenbankMitRolle(t);
  const srv = await starteHermesAufEchtemPostgres(db.adresse, hermesUmgebung(ersatz));
  try {
    durchleitung.zeigeAuf(srv.localUrl);
    const hermes = (pfad, optionen = {}) => abrufMitFrist(`${srv.localUrl}${pfad}`, { redirect: "manual", ...optionen });
    const sitzung = await meldeBeiHermesAn(hermes);

    const vorher = await statusVon(hermes, ZUSTAND_PFAD, sitzung);
    assert.equal(vorher.status, HTTP_GESPERRT, `vor der Zahlung antwortet ${ZUSTAND_PFAD} 403`);

    const checkout = await hermes(CHECKOUT_START_PFAD, { method: "POST", headers: { cookie: sitzung, "content-type": "application/json" }, body: JSON.stringify({ plan: TARIF }) });
    const checkoutText = await checkout.text();
    assert.equal(checkout.status, HTTP_OK, `${CHECKOUT_START_PFAD} soll über den Stripe-Ersatz 200 antworten, war ${checkout.status}: ${checkoutText.slice(0, 200)}`);
    assert.ok(JSON.parse(checkoutText).url, "Hermes gibt die Checkout-Adresse des Ersatzes weiter");

    const meldung = await warteBis(t, { quellen: [durchleitung.quelle], kind: srv.child, ausgabe: () => srv.stdout }, () =>
      durchleitung.meldungen().find((eintrag) => eintrag.pfad === STRIPE_MELDUNG_PFAD && eintrag.status !== null),
    );
    assert.equal(meldung.status, HTTP_OK, `Hermes nimmt die signierte Meldung des Ersatzes an /webhooks/stripe mit 200 an, war ${meldung.status}`);

    const billing = await statusVon(hermes, BILLING_STATUS_PFAD, sitzung);
    assert.equal(billing.status, HTTP_OK, `${BILLING_STATUS_PFAD} antwortet mit der Sitzung 200`);
    const stand = JSON.parse(billing.text);
    assert.equal(stand.status, "active", "der Mandant ist nach der Meldung aktiv");
    assert.equal(stand.planSlug, TARIF, "der Mandant hat den gekauften Tarif");
    assert.equal(stand.hasCard, true, "der Mandant hat eine Karte hinterlegt");

    const { rows } = await mitVerbindung(verwaltungsAdresse(db.adresse), (verwaltung) => verwaltung.query(MANDANT_MIT_KUNDE_SQL));
    assert.deepEqual(rows.map((zeile) => zeile.kyc_level), [KARTE], "der Mandant mit Stripe-Kunde hat die Verifikationsstufe Karte");

    const nachher = await statusVon(hermes, ZUSTAND_PFAD, sitzung);
    assert.equal(nachher.status, HTTP_OK, `nach der Zahlung antwortet ${ZUSTAND_PFAD} mit derselben Sitzung 200, war ${nachher.status}: ${nachher.text.slice(0, 200)}`);
  } finally {
    await srv.stop();
  }
});
