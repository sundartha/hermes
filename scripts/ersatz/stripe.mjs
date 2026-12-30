import { createHmac } from "node:crypto";

import { antworteJson, HTTP_OK, HTTP_FEHLER, findeInRouten, HTTP_ZU_VIELE, jsonVon, musterVon, sendeAnHermes, weg } from "./hilfe.mjs";
import { aboNeu, erzeugeAbos, istAboVollstaendig } from "./stripe-abos.mjs";
import { erzeugeAnfangsbestand } from "./stripe-anfangsbestand.mjs";
import { aufGebaut, fehltBeiStripe, jetztS, kennung, liste, stempel, unterfelder, WAEHRUNG, zeigeAufgeklappt } from "./stripe-bestand.mjs";
import { einmalrechnungsWege } from "./stripe-einmalrechnung.mjs";
import { erzeugeGrenzen } from "./stripe-grenzen.mjs";
import { erzeugeKasse } from "./stripe-kasse.mjs";
import { erzeugeKunden } from "./stripe-kunden.mjs";
import { erzeugeMonatswechsel } from "./stripe-monatswechsel.mjs";
import { erzeugeRechnungsBezahlung } from "./stripe-rechnung-bezahlen.mjs";
import { erzeugeRechnungen, ersteRechnung, rechnungNeu } from "./stripe-rechnungen.mjs";
import { erzeugeTarifwechsel } from "./stripe-tarifwechsel.mjs";
import { erzeugeWiederholung } from "./stripe-wiederholung.mjs";
import { bestaetigeZahlung } from "./stripe-zahlung-bestaetigen.mjs";
import { erzeugeZahlungen } from "./stripe-zahlungen.mjs";
import { erzeugeEinrichtungen, zahlungsmittelNeu } from "./stripe-zahlungsmittel.mjs";
import { erzeugeZeitplaene, istZeitplanVollstaendig, zeitplanNeu } from "./stripe-zeitplaene.mjs";

const EREIGNISSE_HOECHSTENS = 30_000;
const MELDUNG_PFAD = "/webhooks/stripe";
const PERIODE_TAGE = 30;
const SEKUNDEN_JE_TAG = 86_400;
const PREIS_STARTER_CENT = 799;
const PREIS_PLUS_CENT = 1499;
const PREIS_BUSINESS_CENT = 2799;
const PAUSE_ERSTE_MS = 50;
const PAUSE_KURZ_MS = 500;
const PAUSE_MITTEL_MS = 2000;
const PAUSE_LANG_MS = 5000;
const PAUSE_LETZTE_MS = 15_000;
const MELDUNG_PAUSEN_MS = [PAUSE_ERSTE_MS, PAUSE_KURZ_MS, PAUSE_MITTEL_MS, PAUSE_LANG_MS, PAUSE_LETZTE_MS];
const ERFOLG_AB = 200;
const ERFOLG_BIS = 300;
const WEBHOOK_ADRESSEN = Object.freeze([
  "3.18.12.63",
  "3.130.192.231",
  "13.235.14.237",
  "13.235.122.149",
  "18.211.135.69",
  "35.154.171.200",
  "52.15.183.38",
  "54.88.130.119",
  "54.88.130.237",
  "54.187.174.169",
  "54.187.205.235",
  "54.187.216.72",
  "35.157.207.129",
  "3.69.109.8",
  "3.120.168.93",
]);
const KONTEXT = "[ersatz] stripe:";

const PRODUKT = "prod_ersatz";

const KUNDEN = "/v1/customers";
const KUNDE_VORLAGE = "/v1/customers/{customer}";
const KUNDE_MUSTER = musterVon(KUNDE_VORLAGE);
const BEZAHLEN = "/ersatz/kasse-bezahlen";
const BESTAND = "/ersatz/stripe-bestand";
const MONATSWECHSEL = "/ersatz/stripe-monatswechsel";
const ZAHLUNG_ABSCHLIESSEN = "/ersatz/stripe-zahlung-abschliessen";
const EIGENE_WEGE = new Set([BEZAHLEN, BESTAND, MONATSWECHSEL, ZAHLUNG_ABSCHLIESSEN]);
const CHECKOUT = "/v1/checkout/sessions";
const SITZUNG_VORLAGE = "/v1/checkout/sessions/{session}";
const SITZUNG_MUSTER = musterVon(SITZUNG_VORLAGE);
const SITZUNG_ENDE_VORLAGE = "/v1/checkout/sessions/{session}/expire";
const SITZUNG_ENDE_MUSTER = musterVon(SITZUNG_ENDE_VORLAGE);
const ABOS = "/v1/subscriptions";
const EREIGNISSE = "/v1/events";
const ZAHLUNGSMITTEL_VORLAGE = "/v1/payment_methods/{payment_method}";
const ZAHLUNGSMITTEL_MUSTER = musterVon(ZAHLUNGSMITTEL_VORLAGE);
const EINRICHTUNGEN = "/v1/setup_intents";
const EINRICHTUNG_VORLAGE = "/v1/setup_intents/{intent}";
const EINRICHTUNG_MUSTER = musterVon(EINRICHTUNG_VORLAGE);
const EINGABE_VORLAGE = "/v1/setup_intents/{intent}/confirm";
const EINGABE_MUSTER = musterVon(EINGABE_VORLAGE);
const PREIS_VORLAGE = "/v1/prices/{price}";
const PREIS_MUSTER = musterVon(PREIS_VORLAGE);
const ABO_VORLAGE = "/v1/subscriptions/{subscription_exposed_id}";
const ABO_MUSTER = musterVon(ABO_VORLAGE);
const ZEITPLAENE = "/v1/subscription_schedules";
const ZEITPLAN_VORLAGE = "/v1/subscription_schedules/{schedule}";
const ZEITPLAN_MUSTER = musterVon(ZEITPLAN_VORLAGE);
const ZEITPLAN_LOESEN_VORLAGE = "/v1/subscription_schedules/{schedule}/release";
const ZEITPLAN_LOESEN_MUSTER = musterVon(ZEITPLAN_LOESEN_VORLAGE);
const RECHNUNGEN = "/v1/invoices";
const RECHNUNG_VORLAGE = "/v1/invoices/{invoice}";
const RECHNUNG_MUSTER = musterVon(RECHNUNG_VORLAGE);
const STORNO_VORLAGE = "/v1/invoices/{invoice}/void";
const STORNO_MUSTER = musterVon(STORNO_VORLAGE);
const RECHNUNG_BEZAHLEN_VORLAGE = "/v1/invoices/{invoice}/pay";
const RECHNUNG_BEZAHLEN_MUSTER = musterVon(RECHNUNG_BEZAHLEN_VORLAGE);
const BESTAETIGUNG_VORLAGE = "/v1/payment_intents/{intent}/confirm";
const BESTAETIGUNG_MUSTER = musterVon(BESTAETIGUNG_VORLAGE);
const VORSCHAU = "/v1/invoices/create_preview";

const preisNeu = (angaben) => ({
  object: "price",
  ...stempel(),
  active: true,
  billing_scheme: "per_unit",
  currency: WAEHRUNG,
  metadata: {},
  product: PRODUKT,
  type: "recurring",
  ...angaben,
});

function laufendePeriode() {
  const beginn = jetztS();
  return { current_period_start: beginn, current_period_end: beginn + PERIODE_TAGE * SEKUNDEN_JE_TAG };
}

export function signiere(geheimnis, roh) {
  const zeit = jetztS();
  const signatur = createHmac("sha256", geheimnis).update(`${zeit}.${roh}`).digest("hex");
  return `t=${zeit},v1=${signatur}`;
}

export function stripeAbsender(nummer) {
  return WEBHOOK_ADRESSEN[nummer % WEBHOOK_ADRESSEN.length];
}

const hermesAdresse = (umgebung) => (umgebung.HERMES_ADRESSE ?? "").replace(/\/+$/, "");

function meldungsZusteller(hermes, geheimnis, { abgewieseneMeldungen, offeneMeldungen }) {
  let gesendet = 0;
  const stelleZu = async (roh) => {
    const kopf = { "content-type": "application/json", "stripe-signature": signiere(geheimnis, roh), "x-forwarded-for": stripeAbsender(gesendet) };
    gesendet += 1;
    const status = await sendeAnHermes(hermes, { pfad: MELDUNG_PFAD, kopf, roh });
    if (status === HTTP_ZU_VIELE) abgewieseneMeldungen.zaehle();
    if (status < ERFOLG_AB || status >= ERFOLG_BIS) throw new Error(`Hermes antwortet ${status}`);
  };

  const versuche = (ereignis, versuch) => {
    const erneut = (fehler) => {
      console.error(KONTEXT, `Meldung ${ereignis.id} Versuch ${versuch + 1} von ${MELDUNG_PAUSEN_MS.length}:`, fehler.message);
      if (versuch + 1 < MELDUNG_PAUSEN_MS.length) versuche(ereignis, versuch + 1);
      else offeneMeldungen.zaehleAb();
    };
    setTimeout(() => stelleZu(JSON.stringify(ereignis)).then(offeneMeldungen.zaehleAb, erneut), MELDUNG_PAUSEN_MS[versuch]).unref();
  };
  return (ereignis) => {
    offeneMeldungen.zaehle();
    versuche(ereignis, 0);
  };
}

function erzeugeEreignisse(meldeAnHermes) {
  const ereignisse = [];
  const lege = (type, objekt) => {
    const ereignis = { id: kennung("evt"), object: "event", type, ...stempel(), pending_webhooks: 1, data: { object: objekt } };
    if (ereignisse.length >= EREIGNISSE_HOECHSTENS) ereignisse.shift();
    ereignisse.push(ereignis);
    meldeAnHermes(ereignis);
  };
  return {
    ereignisse,
    meldeKauf(sitzung, abo) {
      lege("customer.subscription.created", abo);
      lege("invoice.paid", ersteRechnung(abo));
      lege("checkout.session.completed", sitzung);
    },
  };
}

const zeigeEinzeln = (antwort, speicher, id) => {
  const eintrag = speicher.get(id);
  return eintrag ? antworteJson(antwort, HTTP_OK, eintrag) : fehltBeiStripe(antwort);
};

const zeigeEreignisse = (antwort, ereignisse, abfrage) => {
  const seit = Number(abfrage.get("created[gte]") ?? 0);
  return antworteJson(antwort, HTTP_OK, liste(EREIGNISSE, ereignisse.filter((eintrag) => eintrag.created >= seit)));
};

const zeigeSitzungen = (antwort, { sitzungen, verweise, abfrage }) => {
  const kundeId = abfrage.get("customer");
  const status = abfrage.get("status");
  const treffer = [...sitzungen.values()].filter((sitzung) => (!kundeId || sitzung.customer === kundeId) && (!status || sitzung.status === status));
  return zeigeAufgeklappt(antwort, { verweise, abfrage, objekt: liste(CHECKOUT, treffer) });
};

function betragJePreis(umgebung) {
  const betraege = new Map([
    [umgebung.STRIPE_PLUS_PRICE_ID, PREIS_PLUS_CENT],
    [umgebung.STRIPE_BUSINESS_PRICE_ID, PREIS_BUSINESS_CENT],
  ]);
  return (id) => betraege.get(id) ?? PREIS_STARTER_CENT;
}

export function erzeugeStripe(umgebung, { werte, abgewieseneAufrufe, abgewieseneMeldungen, offeneMeldungen }) {
  const kunden = erzeugeKunden();
  const abos = new Map();
  const zahlungsmittel = new Map();
  const preise = new Map();
  const zeitplaene = new Map();
  const rechnungen = new Map();
  const sitzungen = new Map();
  const { ereignisse, meldeKauf } = erzeugeEreignisse(meldungsZusteller(hermesAdresse(umgebung), umgebung.ERSATZ_STRIPE_GEHEIMNIS, { abgewieseneMeldungen, offeneMeldungen }));

  const betragVon = betragJePreis(umgebung);
  const preisZu = (id) => preise.get(id) ?? preisNeu({ id, unit_amount: betragVon(id) });
  const aboMitPreisen = ({ items, ...angaben }) => aboNeu({ ...angaben, items: { data: items.data.map((posten) => ({ ...posten, price: preisZu(posten.price) })) } });

  const legeAboAn = (kundeId, roh) => {
    const zahlung = zahlungsmittelNeu();
    zahlungsmittel.set(zahlung.id, zahlung);
    const abo = aboMitPreisen({
      customer: kundeId,
      default_payment_method: zahlung.id,
      metadata: unterfelder(roh, "subscription_data[metadata]["),
      items: { data: [{ price: new URLSearchParams(roh).get("line_items[0][price]"), ...laufendePeriode() }] },
    });
    abos.set(abo.id, abo);
    return abo;
  };

  const aboPlatzFrei = () => Boolean(aufGebaut(abos) && aufGebaut(zahlungsmittel));
  const kasse = erzeugeKasse({ sitzungen, kunden, aboPlatzFrei, legeAboAn, meldeKauf });

  const einrichtungen = erzeugeEinrichtungen({ kunden: kunden.speicher, zahlungsmittel });
  const zahlungen = erzeugeZahlungen({ abos, rechnungen });
  const bezahlung = erzeugeRechnungsBezahlung({ rechnungen, zahlungen, zahlungsmittel });
  const einmalrechnungen = einmalrechnungsWege({ kunden: kunden.speicher, rechnungen, zahlungen, preisZu });
  const tarifwechsel = erzeugeTarifwechsel({ abos, rechnungen, zahlungen, preisZu });
  const verweise = { subscription: abos, customer: kunden.speicher, default_payment_method: zahlungsmittel, schedule: zeitplaene };
  const aboWege = erzeugeAbos({ abos, wechsleTarif: tarifwechsel.wechsle, verweise });
  const zeitplanWege = erzeugeZeitplaene({ abos, zeitplaene });
  const wechsleMonat = erzeugeMonatswechsel({ abos, zeitplaene, preisZu, loeseZeitplan: zeitplanWege.loeseZeitplan });
  const rechnungsWege = erzeugeRechnungen({ abos, zeitplaene, rechnungen, zahlungen, preisZu, wechselvorschau: tarifwechsel.vorschau });
  const legeBestandAn = erzeugeAnfangsbestand({
    preise: { speicher: preise, neu: preisNeu },
    zahlungsmittel: { speicher: zahlungsmittel, neu: zahlungsmittelNeu },
    einrichtungen: einrichtungen.bestand,
    kunden: { speicher: kunden.speicher, neu: kunden.kundeNeu },
    abos: { speicher: abos, neu: aboMitPreisen, istVollstaendig: istAboVollstaendig },
    zeitplaene: { speicher: zeitplaene, neu: zeitplanNeu, istVollstaendig: istZeitplanVollstaendig },
    rechnungen: { speicher: rechnungen, neu: rechnungNeu },
    wechselvorschauen: tarifwechsel.vorgaben,
    zahlungsausgaenge: bezahlung.ausgaenge,
  });

  const behandler = [
    [weg("POST", KUNDEN), ({ antwort, roh }) => kunden.lege(antwort, roh)],
    [weg("POST", KUNDE_VORLAGE), ({ antwort, pfad, roh }) => kunden.aendere(antwort, decodeURIComponent(KUNDE_MUSTER.exec(pfad)[1]), roh)],
    [weg("POST", BEZAHLEN), ({ antwort, roh }) => kasse.bezahle(antwort, jsonVon(roh))],
    [weg("POST", BESTAND), ({ antwort, roh }) => legeBestandAn(antwort, jsonVon(roh))],
    [weg("POST", MONATSWECHSEL), ({ antwort, roh }) => wechsleMonat(antwort, jsonVon(roh))],
    [weg("POST", ZAHLUNG_ABSCHLIESSEN), ({ antwort, roh }) => zahlungen.schliesseAb(antwort, jsonVon(roh))],
    [weg("POST", CHECKOUT), ({ antwort, roh }) => kasse.oeffne(antwort, roh)],
    [weg("GET", CHECKOUT), ({ antwort, abfrage }) => zeigeSitzungen(antwort, { sitzungen, verweise, abfrage })],
    [weg("GET", SITZUNG_VORLAGE), ({ antwort, pfad }) => zeigeEinzeln(antwort, sitzungen, decodeURIComponent(SITZUNG_MUSTER.exec(pfad)[1]))],
    [weg("POST", SITZUNG_VORLAGE), ({ antwort, pfad, roh }) => kasse.vermerke(antwort, decodeURIComponent(SITZUNG_MUSTER.exec(pfad)[1]), roh)],
    [weg("POST", SITZUNG_ENDE_VORLAGE), ({ antwort, pfad }) => kasse.beende(antwort, decodeURIComponent(SITZUNG_ENDE_MUSTER.exec(pfad)[1]))],
    [weg("GET", ABOS), ({ antwort, abfrage }) => aboWege.liste(antwort, abfrage)],
    [weg("GET", ABO_VORLAGE), ({ antwort, pfad, abfrage }) => aboWege.zeige(antwort, decodeURIComponent(ABO_MUSTER.exec(pfad)[1]), abfrage)],
    [weg("POST", ABO_VORLAGE), ({ antwort, pfad, roh }) => aboWege.aendere(antwort, decodeURIComponent(ABO_MUSTER.exec(pfad)[1]), roh)],
    [weg("POST", ZEITPLAENE), ({ antwort, roh }) => zeitplanWege.legeAn(antwort, roh)],
    [weg("POST", ZEITPLAN_VORLAGE), ({ antwort, pfad, roh }) => zeitplanWege.aendere(antwort, decodeURIComponent(ZEITPLAN_MUSTER.exec(pfad)[1]), roh)],
    [weg("POST", ZEITPLAN_LOESEN_VORLAGE), ({ antwort, pfad }) => zeitplanWege.loese(antwort, decodeURIComponent(ZEITPLAN_LOESEN_MUSTER.exec(pfad)[1]))],
    [weg("GET", RECHNUNGEN), ({ antwort, abfrage }) => rechnungsWege.liste(antwort, abfrage)],
    ...einmalrechnungen,
    [weg("GET", RECHNUNG_VORLAGE), ({ antwort, pfad, abfrage }) => rechnungsWege.zeige(antwort, decodeURIComponent(RECHNUNG_MUSTER.exec(pfad)[1]), abfrage)],
    [weg("POST", VORSCHAU), ({ antwort, roh }) => rechnungsWege.vorschau(antwort, roh)],
    [weg("POST", STORNO_VORLAGE), ({ antwort, pfad }) => rechnungsWege.storniere(antwort, decodeURIComponent(STORNO_MUSTER.exec(pfad)[1]))],
    [weg("POST", RECHNUNG_BEZAHLEN_VORLAGE), ({ antwort, pfad, roh }) => bezahlung.bezahle(antwort, decodeURIComponent(RECHNUNG_BEZAHLEN_MUSTER.exec(pfad)[1]), roh)],
    [weg("POST", BESTAETIGUNG_VORLAGE), ({ antwort, pfad, roh }) => bestaetigeZahlung(zahlungen)(antwort, decodeURIComponent(BESTAETIGUNG_MUSTER.exec(pfad)[1]), roh)],
    [weg("GET", EREIGNISSE), ({ antwort, abfrage }) => zeigeEreignisse(antwort, ereignisse, abfrage)],
    [weg("GET", ZAHLUNGSMITTEL_VORLAGE), ({ antwort, pfad }) => zeigeEinzeln(antwort, zahlungsmittel, decodeURIComponent(ZAHLUNGSMITTEL_MUSTER.exec(pfad)[1]))],
    [weg("POST", EINRICHTUNGEN), ({ antwort, roh }) => einrichtungen.legeAn(antwort, roh)],
    [weg("GET", EINRICHTUNG_VORLAGE), ({ antwort, pfad }) => zeigeEinzeln(antwort, einrichtungen.bestand.speicher, decodeURIComponent(EINRICHTUNG_MUSTER.exec(pfad)[1]))],
    [weg("POST", EINGABE_VORLAGE), ({ antwort, pfad, roh }) => einrichtungen.gibEin(antwort, decodeURIComponent(EINGABE_MUSTER.exec(pfad)[1]), roh)],
    [weg("GET", PREIS_VORLAGE), ({ antwort, pfad }) => antworteJson(antwort, HTTP_OK, preisZu(decodeURIComponent(PREIS_MUSTER.exec(pfad)[1])))],
  ];
  const finde = findeInRouten(behandler.map(([eintrag, fuehreAus]) => [eintrag, { art: `${eintrag.methode} ${eintrag.vorlage}`, fuehreAus }]));
  const begrenze = erzeugeGrenzen(werte, abgewieseneAufrufe);
  const einmalJeSchluessel = erzeugeWiederholung();

  return {
    name: "stripe",
    fehler: (antwort) => antworteJson(antwort, HTTP_FEHLER, { error: { type: "api_error", message: "Ersatz: erfundener Fehler" } }),
    zugang: (methode, pfad) => (pfad.startsWith("/v1/") || EIGENE_WEGE.has(pfad) ? "bearer" : null),
    wege: behandler.map(([eintrag]) => eintrag),
    behandle(kontext) {
      const { art, fuehreAus } = finde(kontext.methode, kontext.pfad).ziel;
      const beantworte = () => einmalJeSchluessel(kontext, fuehreAus);
      return EIGENE_WEGE.has(kontext.pfad) ? beantworte() : begrenze(kontext.antwort, art, beantworte);
    },
  };
}
