import assert from "node:assert/strict";

import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { offeneAnfragenBis, starteErsatz, ZUGANGS_KOPF } from "../last/ersatz-starten.js";
import { ERSATZ_ZUGANG_TESTWERT } from "./erfundene-geheimnisse.js";

const HTTP_OK = 200;
const BESTELLUNGEN_PFAD = "/ersatz/bestellungen";
const ANFRAGEN_PFAD = "/ersatz/anfragen";
const STRIPE_BESTAND_PFAD = "/ersatz/stripe-bestand";
const MONATSWECHSEL_PFAD = "/ersatz/stripe-monatswechsel";
const KASSE_BEZAHLEN_PFAD = "/ersatz/kasse-bezahlen";
const ZAHLUNG_ABSCHLIESSEN_PFAD = "/ersatz/stripe-zahlung-abschliessen";

export const sendeBestellung = (ersatz, bestellung, kopf = ZUGANGS_KOPF) =>
  ersatz.hole(BESTELLUNGEN_PFAD, { method: "POST", headers: { "content-type": "application/json", ...kopf }, body: JSON.stringify(bestellung) });

export const sendeRuecknahme = (ersatz, id, kopf = ZUGANGS_KOPF) => ersatz.hole(`${BESTELLUNGEN_PFAD}/${id}`, { method: "DELETE", headers: kopf });

export const frageMitschrift = (ersatz, abfrage = {}, { kopf = ZUGANGS_KOPF, signal } = {}) =>
  ersatz.hole(`${ANFRAGEN_PFAD}?${new URLSearchParams(abfrage)}`, { headers: kopf, signal });

export async function bestelle(ersatz, bestellung) {
  const antwort = await sendeBestellung(ersatz, bestellung);
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `der Nachbau nimmt die Bestellung ${JSON.stringify(bestellung)} an, bekam: ${text}`);
  return JSON.parse(text).id;
}

export async function nimmZurueck(ersatz, id) {
  const antwort = await sendeRuecknahme(ersatz, id);
  assert.equal(antwort.status, HTTP_OK, `der Nachbau nimmt die Bestellung ${id} zurueck, bekam: ${await antwort.text()}`);
}

export const sendeStripeBestand = (ersatz, bestand, kopf = ZUGANGS_KOPF) =>
  ersatz.hole(STRIPE_BESTAND_PFAD, { method: "POST", headers: { "content-type": "application/json", ...kopf }, body: JSON.stringify(bestand) });

export async function legeStripeBestandAn(ersatz, bestand) {
  const antwort = await sendeStripeBestand(ersatz, bestand);
  assert.equal(antwort.status, HTTP_OK, `der Nachbau legt den Stripe-Bestand an, bekam: ${await antwort.text()}`);
}

export const sendeMonatswechsel = (ersatz, auftrag, kopf = ZUGANGS_KOPF) =>
  ersatz.hole(MONATSWECHSEL_PFAD, { method: "POST", headers: { "content-type": "application/json", ...kopf }, body: JSON.stringify(auftrag) });

export async function wechsleMonat(ersatz, auftrag) {
  const antwort = await sendeMonatswechsel(ersatz, auftrag);
  assert.equal(antwort.status, HTTP_OK, `bei Stripe beginnt der naechste Monat des Abos ${auftrag.abo}, bekam: ${await antwort.text()}`);
}

export const sendeZahlungsabschluss = (ersatz, auftrag, kopf = ZUGANGS_KOPF) =>
  ersatz.hole(ZAHLUNG_ABSCHLIESSEN_PFAD, { method: "POST", headers: { "content-type": "application/json", ...kopf }, body: JSON.stringify(auftrag) });

export async function schliesseZahlungAb(ersatz, clientSecret) {
  const antwort = await sendeZahlungsabschluss(ersatz, { client_secret: clientSecret });
  assert.equal(antwort.status, HTTP_OK, `bei Stripe geht die Zahlung ein, bekam: ${await antwort.text()}`);
}

export async function bezahleKasse(ersatz, angaben) {
  const antwort = await ersatz.hole(KASSE_BEZAHLEN_PFAD, { method: "POST", headers: { "content-type": "application/json", ...ZUGANGS_KOPF }, body: JSON.stringify(angaben) });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `der Kaeufer bezahlt die Kasse ${angaben.kasse}, bekam: ${text}`);
  return JSON.parse(text);
}

export const einrichtungPfad = (clientSecret) => `/v1/setup_intents/${clientSecret.split("_secret_")[0]}`;

export async function beauftrageStripe(ersatz, pfad, felder = {}) {
  const antwort = await ersatz.hole(pfad, { method: "POST", headers: ZUGANGS_KOPF, body: new URLSearchParams(felder) });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `Stripe fuehrt POST ${pfad} mit ${JSON.stringify(felder)} aus, bekam: ${text}`);
  return JSON.parse(text);
}

export async function gibZahlungsmittelEin(ersatz, { clientSecret, zahlungsmittel }) {
  const { id } = await beauftrageStripe(ersatz, `${einrichtungPfad(clientSecret)}/confirm`, { payment_method: zahlungsmittel });
  return id;
}

export async function leseAnfragen(ersatz, abfrage, signal) {
  const antwort = await frageMitschrift(ersatz, abfrage, { signal });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `der Nachbau zeigt die Anfragen zu ${JSON.stringify(abfrage ?? "allen Wegen")}, bekam: ${text}`);
  return JSON.parse(text);
}

const NUR_DIE_STATUSFRAGE = 1;
const ZWISCHENFRAGE_PFAD = "/jwks";

async function offeneAnfragenNachZwischenfrage(nachbau) {
  await (await nachbau.hole(ZWISCHENFRAGE_PFAD)).arrayBuffer();
  return (await nachbau.status()).offeneAnfragen;
}

export async function halteBisZurFrist(t, nachbau, { weg, stoerung = {}, alsNaechste = 1, fristMs, anfrage }) {
  steuereTestUhr({ art: "anhalten" });
  await offeneAnfragenBis(nachbau, NUR_DIE_STATUSFRAGE);
  const bestellung = await nachbau.bestelle({ ...weg, ...stoerung, ausbleibt: true });
  const bisher = await nachbau.anfragen(weg);
  const antwort = anfrage();
  await nachbau.warteAufAnfragen(t, weg, bisher.length + alsNaechste);
  steuereTestUhr({ art: "vorstellen", ms: fristMs - 1 });
  assert.equal(await offeneAnfragenNachZwischenfrage(nachbau), NUR_DIE_STATUSFRAGE + 1, `kurz vor Ablauf von ${fristMs} ms wartet genau eine Anfrage noch auf ${weg.methode} ${weg.pfad}`);
  steuereTestUhr({ art: "vorstellen", ms: 1 });
  return { bestellung, antwort: await antwort };
}

export const schweigeBisZurFrist = async (...angaben) => (await halteBisZurFrist(...angaben)).antwort;

const umgebungFuerHermes = (url) => ({
  ANTHROPIC_BASE_URL: url,
  BREVO_API_BASE: url,
  ELEVENLABS_API_BASE: url,
  EXA_API_BASE: url,
  STRIPE_API_BASE: url,
  TELNYX_API_BASE: url,
  WORKOS_API_BASE: url,
  ELEVENLABS_API_KEY: ERSATZ_ZUGANG_TESTWERT,
  STRIPE_SECRET_KEY: ERSATZ_ZUGANG_TESTWERT,
  TELNYX_API_KEY: ERSATZ_ZUGANG_TESTWERT,
});

export async function starteNachbau(t, umgebung = {}, einstellungen = {}) {
  const ersatz = await starteErsatz(t, { HERMES_ADRESSE: "", ...umgebung }, { mitschrift: "an", ...einstellungen });
  return {
    ...ersatz,
    umgebungFuerHermes: umgebungFuerHermes(ersatz.url),
    bestelle: (bestellung) => bestelle(ersatz, bestellung),
    legeStripeBestandAn: (bestand) => legeStripeBestandAn(ersatz, bestand),
    wechsleMonat: (auftrag) => wechsleMonat(ersatz, auftrag),
    schliesseZahlungAb: (clientSecret) => schliesseZahlungAb(ersatz, clientSecret),
    bezahleKasse: (angaben) => bezahleKasse(ersatz, angaben),
    beauftrageStripe: (pfad, felder) => beauftrageStripe(ersatz, pfad, felder),
    gibZahlungsmittelEin: (angaben) => gibZahlungsmittelEin(ersatz, angaben),
    nimmZurueck: (id) => nimmZurueck(ersatz, id),
    anfragen: (weg) => leseAnfragen(ersatz, weg),
    warteAufAnfragen: (t, weg, mindestens = 1) => leseAnfragen(ersatz, { ...weg, mindestens }, t.signal),
  };
}
