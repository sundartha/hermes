import { createHmac, randomBytes } from "node:crypto";

import { antworteJson, HTTP_NICHT_GEFUNDEN, HTTP_OK, HTTP_UNGUELTIG, HTTP_ZU_VIELE, HTTP_FEHLER, HOECHSTENS_KUNDEN, findeInRouten, musterVon, sendeAnHermes, weg } from "./hilfe.mjs";

const EREIGNISSE_HOECHSTENS = 10_000;
const MELDUNG_PFAD = "/webhooks/stripe";
const EREIGNIS_ART = "checkout.session.completed";
const PERIODE_TAGE = 30;
const SEKUNDEN_JE_TAG = 86_400;
const MS_JE_SEKUNDE = 1000;
const PREIS_STARTER_CENT = 499;
const PREIS_BUSINESS_CENT = 999;
const KENNUNG_BYTES = 9;
const PAUSE_ERSTE_MS = 50;
const PAUSE_KURZ_MS = 500;
const PAUSE_MITTEL_MS = 2000;
const PAUSE_LANG_MS = 5000;
const PAUSE_LETZTE_MS = 15_000;
const MELDUNG_PAUSEN_MS = [PAUSE_ERSTE_MS, PAUSE_KURZ_MS, PAUSE_MITTEL_MS, PAUSE_LANG_MS, PAUSE_LETZTE_MS];
const ERFOLG_AB = 200;
const ERFOLG_BIS = 300;
const KONTEXT = "[ersatz] stripe:";
const PORTAL_ADRESSE = "https://stripe.ersatz.invalid/portal";

const WAEHRUNG = "eur";
const SITZUNG_GUELTIG_TAGE = 1;
const PORTAL_KONFIGURATION = "bpc_ersatz";
const PRODUKT = "prod_ersatz";

const KUNDEN = "/v1/customers";
const CHECKOUT = "/v1/checkout/sessions";
const SITZUNG_VORLAGE = "/v1/checkout/sessions/{session}";
const SITZUNG_MUSTER = musterVon(SITZUNG_VORLAGE);
const SITZUNG_ENDE_VORLAGE = "/v1/checkout/sessions/{session}/expire";
const SITZUNG_ENDE_MUSTER = musterVon(SITZUNG_ENDE_VORLAGE);
const ABOS = "/v1/subscriptions";
const EREIGNISSE = "/v1/events";
const PORTAL = "/v1/billing_portal/sessions";
const ZAHLUNGSMITTEL_VORLAGE = "/v1/payment_methods/{payment_method}";
const ZAHLUNGSMITTEL_MUSTER = musterVon(ZAHLUNGSMITTEL_VORLAGE);
const PREIS_VORLAGE = "/v1/prices/{price}";
const PREIS_MUSTER = musterVon(PREIS_VORLAGE);
const ABO_VORLAGE = "/v1/subscriptions/{subscription_exposed_id}";
const ABO_MUSTER = musterVon(ABO_VORLAGE);

const kennung = (vorsatz) => `${vorsatz}_${randomBytes(KENNUNG_BYTES).toString("hex")}`;
const jetztS = () => Math.floor(Date.now() / MS_JE_SEKUNDE);
const aufGebaut = (map) => (map.size >= HOECHSTENS_KUNDEN ? null : map);

const unterfelder = (roh, vorsatz) => {
  const ergebnis = {};
  for (const [name, wert] of new URLSearchParams(roh)) if (name.startsWith(vorsatz)) ergebnis[name.slice(vorsatz.length).replace(/\]$/, "")] = wert;
  return ergebnis;
};

const stempel = () => ({ created: jetztS(), livemode: false });
const liste = (url, data) => ({ object: "list", has_more: false, url, data });

const preisVon = (id, betrag) => ({
  id,
  object: "price",
  ...stempel(),
  active: true,
  billing_scheme: "per_unit",
  currency: WAEHRUNG,
  metadata: {},
  product: PRODUKT,
  type: "recurring",
  unit_amount: betrag,
});

const zahlungsmittelNeu = () => ({ id: kennung("pm"), object: "payment_method", ...stempel(), billing_details: {}, type: "card" });

function aboNeu({ kundeId, metadata, zahlung, preis }) {
  const id = kennung("sub");
  const beginn = jetztS();
  const periode = { current_period_start: beginn, current_period_end: beginn + PERIODE_TAGE * SEKUNDEN_JE_TAG };
  const posten = { id: kennung("si"), object: "subscription_item", created: beginn, discounts: [], metadata: {}, price: preis, subscription: id, ...periode };
  return {
    id,
    object: "subscription",
    ...stempel(),
    automatic_tax: { enabled: false },
    billing_cycle_anchor: beginn,
    billing_mode: { type: "flexible" },
    billing_schedules: [],
    cancel_at_period_end: false,
    collection_method: "charge_automatically",
    currency: WAEHRUNG,
    customer: kundeId,
    default_payment_method: zahlung,
    discounts: [],
    invoice_settings: { issuer: { type: "self" } },
    items: liste(`/v1/subscription_items?subscription=${id}`, [posten]),
    metadata,
    start_date: beginn,
    status: "active",
  };
}

function sitzungNeu(kundeId, modus) {
  const id = kennung("cs");
  return {
    id,
    object: "checkout.session",
    ...stempel(),
    automatic_tax: { enabled: false },
    custom_fields: [],
    custom_text: {},
    customer: kundeId,
    expires_at: jetztS() + SITZUNG_GUELTIG_TAGE * SEKUNDEN_JE_TAG,
    mode: modus ?? "subscription",
    payment_method_types: ["card"],
    payment_status: "paid",
    status: "complete",
    shipping_options: [],
    url: `https://stripe.ersatz.invalid/pay/${id}`,
  };
}

export function signiere(geheimnis, roh) {
  const zeit = jetztS();
  const signatur = createHmac("sha256", geheimnis).update(`${zeit}.${roh}`).digest("hex");
  return `t=${zeit},v1=${signatur}`;
}

function meldungsZusteller(hermes, geheimnis) {
  const stelleZu = async (roh) => {
    const kopf = { "content-type": "application/json", "stripe-signature": signiere(geheimnis, roh) };
    const status = await sendeAnHermes(hermes, { pfad: MELDUNG_PFAD, kopf, roh });
    if (status < ERFOLG_AB || status >= ERFOLG_BIS) throw new Error(`Hermes antwortet ${status}`);
  };

  const meldeAnHermes = (ereignis, versuch = 0) => {
    const erneut = (fehler) => {
      console.error(KONTEXT, `Meldung ${ereignis.id} Versuch ${versuch + 1} von ${MELDUNG_PAUSEN_MS.length}:`, fehler.message);
      if (versuch + 1 < MELDUNG_PAUSEN_MS.length) meldeAnHermes(ereignis, versuch + 1);
    };
    setTimeout(() => stelleZu(JSON.stringify(ereignis)).catch(erneut), MELDUNG_PAUSEN_MS[versuch]).unref();
  };
  return meldeAnHermes;
}

export function erzeugeStripe(umgebung) {
  const hermes = (umgebung.HERMES_ADRESSE ?? "").replace(/\/+$/, "");
  const kunden = new Map();
  const abos = new Map();
  const zahlungsmittel = new Map();
  const ereignisse = [];
  const sitzungen = new Map();
  const meldeAnHermes = meldungsZusteller(hermes, umgebung.ERSATZ_STRIPE_GEHEIMNIS);

  const legeEreignisAn = (sitzung) => {
    const ereignis = { id: kennung("evt"), object: "event", type: EREIGNIS_ART, ...stempel(), pending_webhooks: 1, data: { object: sitzung } };
    if (ereignisse.length >= EREIGNISSE_HOECHSTENS) ereignisse.shift();
    ereignisse.push(ereignis);
    return ereignis;
  };

  const legeKundeAn = (antwort, roh) => {
    if (!aufGebaut(kunden)) return antworteJson(antwort, HTTP_ZU_VIELE, { error: { message: "zu viele Kunden" } });
    const kunde = { id: kennung("cus"), object: "customer", ...stempel(), metadata: unterfelder(roh, "metadata[") };
    kunden.set(kunde.id, kunde);
    return antworteJson(antwort, HTTP_OK, kunde);
  };

  const legeAboAn = (kundeId, roh) => {
    const preisId = new URLSearchParams(roh).get("line_items[0][price]");
    const zahlung = zahlungsmittelNeu();
    zahlungsmittel.set(zahlung.id, zahlung);
    const abo = aboNeu({ kundeId, zahlung, metadata: unterfelder(roh, "subscription_data[metadata]["), preis: preisVon(preisId, betragVon(preisId)) });
    abos.set(abo.id, abo);
    return abo;
  };

  const hatLaufendesAbo = (kundeId) => [...abos.values()].some((abo) => abo.customer === kundeId && abo.status === "active");

  const checkout = (antwort, roh) => {
    const form = new URLSearchParams(roh);
    const kundeId = form.get("customer");
    if (kundeId && hatLaufendesAbo(kundeId)) return antworteJson(antwort, HTTP_OK, sitzungNeu(kundeId, form.get("mode")));
    if (!kundeId || !aufGebaut(abos) || !aufGebaut(zahlungsmittel)) return antworteJson(antwort, kundeId ? HTTP_ZU_VIELE : HTTP_UNGUELTIG, { error: { message: "Kunde fehlt oder Speicher voll" } });
    legeAboAn(kundeId, roh);
    const sitzung = sitzungNeu(kundeId, form.get("mode"));
    const ereignis = legeEreignisAn(sitzung);
    sitzungen.set(sitzung.id, sitzung);
    antworteJson(antwort, HTTP_OK, sitzung);
    return meldeAnHermes(ereignis);
  };

  const listeSitzungen = (antwort, abfrage) => {
    const kundeId = abfrage.get("customer");
    const status = abfrage.get("status");
    const treffer = [...sitzungen.values()].filter((sitzung) => (!kundeId || sitzung.customer === kundeId) && (!status || sitzung.status === status));
    return antworteJson(antwort, HTTP_OK, liste(CHECKOUT, treffer));
  };

  const beendeSitzung = (antwort, id) => {
    const sitzung = sitzungen.get(id);
    if (!sitzung) return antworteJson(antwort, HTTP_UNGUELTIG, { error: { message: "unbekannte Sitzung" } });
    if (sitzung.status === "open") sitzung.status = "expired";
    return antworteJson(antwort, HTTP_OK, sitzung);
  };

  const listeAbos = (antwort, abfrage) => {
    const kundeId = abfrage.get("customer");
    return antworteJson(antwort, HTTP_OK, liste(ABOS, [...abos.values()].filter((abo) => !kundeId || abo.customer === kundeId)));
  };

  const zeigeEinzeln = (antwort, speicher, id) => {
    const eintrag = speicher.get(id);
    return eintrag ? antworteJson(antwort, HTTP_OK, eintrag) : antworteJson(antwort, HTTP_NICHT_GEFUNDEN, { error: { code: "resource_missing", message: "nicht gefunden" } });
  };

  const zeigeEreignisse = (antwort, abfrage) => {
    const seit = Number(abfrage.get("created[gte]") ?? 0);
    return antworteJson(antwort, HTTP_OK, liste(EREIGNISSE, ereignisse.filter((eintrag) => eintrag.created >= seit)));
  };

  const betragVon = (id) => (id === umgebung.STRIPE_BUSINESS_PRICE_ID ? PREIS_BUSINESS_CENT : PREIS_STARTER_CENT);

  const zeigePreis = (antwort, id) => antworteJson(antwort, HTTP_OK, preisVon(id, betragVon(id)));

  const zeigePortal = (antwort, roh) => {
    const kundeId = new URLSearchParams(roh).get("customer") ?? "";
    return antworteJson(antwort, HTTP_OK, { id: kennung("bps"), object: "billing_portal.session", ...stempel(), configuration: PORTAL_KONFIGURATION, customer: kundeId, url: PORTAL_ADRESSE });
  };

  const behandler = [
    [weg("POST", KUNDEN), ({ antwort, roh }) => legeKundeAn(antwort, roh)],
    [weg("POST", CHECKOUT), ({ antwort, roh }) => checkout(antwort, roh)],
    [weg("GET", CHECKOUT), ({ antwort, abfrage }) => listeSitzungen(antwort, abfrage)],
    [weg("GET", SITZUNG_VORLAGE), ({ antwort, pfad }) => zeigeEinzeln(antwort, sitzungen, decodeURIComponent(SITZUNG_MUSTER.exec(pfad)[1]))],
    [weg("POST", SITZUNG_ENDE_VORLAGE), ({ antwort, pfad }) => beendeSitzung(antwort, decodeURIComponent(SITZUNG_ENDE_MUSTER.exec(pfad)[1]))],
    [weg("POST", PORTAL), ({ antwort, roh }) => zeigePortal(antwort, roh)],
    [weg("GET", ABOS), ({ antwort, abfrage }) => listeAbos(antwort, abfrage)],
    [weg("GET", ABO_VORLAGE), ({ antwort, pfad }) => zeigeEinzeln(antwort, abos, decodeURIComponent(ABO_MUSTER.exec(pfad)[1]))],
    [weg("GET", EREIGNISSE), ({ antwort, abfrage }) => zeigeEreignisse(antwort, abfrage)],
    [weg("GET", ZAHLUNGSMITTEL_VORLAGE), ({ antwort, pfad }) => zeigeEinzeln(antwort, zahlungsmittel, decodeURIComponent(ZAHLUNGSMITTEL_MUSTER.exec(pfad)[1]))],
    [weg("GET", PREIS_VORLAGE), ({ antwort, pfad }) => zeigePreis(antwort, decodeURIComponent(PREIS_MUSTER.exec(pfad)[1]))],
  ];
  const finde = findeInRouten(behandler);

  return {
    name: "stripe",
    fehler: (antwort) => antworteJson(antwort, HTTP_FEHLER, { error: { type: "api_error", message: "Ersatz: erfundener Fehler" } }),
    zugang: (methode, pfad) => (pfad.startsWith("/v1/") ? "bearer" : null),
    wege: behandler.map(([eintrag]) => eintrag),
    behandle(kontext) {
      finde(kontext.methode, kontext.pfad).ziel(kontext);
    },
  };
}
