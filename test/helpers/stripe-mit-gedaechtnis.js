import { rechnungseinzug, rechnungsliste } from "./stripe-offene-rechnungen.js";
import { AUF_WUNSCH, wechselkasse, zahlungAbbrechen } from "./stripe-wechsel-zahlung.js";
import { einrichtungFehlt, setztZahlungsmittel, zahlungsmittelVerwaltung } from "./stripe-zahlungsmittel.js";
import { OHNE_KUENDIGUNG, jetztS, zeitplanVerwaltung } from "./stripe-zeitplaene.js";

const ABOS = "/v1/subscriptions";
const RECHNUNGEN = "/v1/invoices";
const VORSCHAU = "/v1/invoices/create_preview";
const ZAHLUNGEN = "/v1/payment_intents";
const ZEITPLAENE = "/v1/subscription_schedules";
const EINRICHTUNGEN = "/v1/setup_intents";
const HOECHSTTIEFE_EXPAND = 4;
const HTTP_FALSCHE_ANFRAGE = 400;
const HTTP_NICHT_DA = 404;

export const STRIPE_AUFRUF = Object.freeze({
  ABO_LISTE: "Liste der Abos",
  ABO: "einzelnes Abo",
  RECHNUNGEN: "Liste der Rechnungen",
  VORSCHAU: "Vorschau der nächsten Rechnung",
});

export const STRIPE_ZAHLUNGSAUFRUF = Object.freeze({
  RECHNUNG: "einzelne Rechnung",
  ZAHLUNG: "einzelne Zahlung",
  EINRICHTUNG: "Einrichtung eines Zahlungsmittels",
});

export const STRIPE_AUFTRAG = Object.freeze({
  ABO_AENDERN: "Abo ändern",
  ABO_MERKMAL: "Merkmal am Abo festhalten",
  TARIF_WECHSELN: "Abo auf anderen Tarif umstellen",
  ZEITPLAN_ANLEGEN: "Zeitplan für das Abo anlegen",
  ZEITPLAN_AENDERN: "Phasen des Zeitplans setzen",
  ZEITPLAN_LOESEN: "Zeitplan vom Abo lösen",
  RECHNUNG_STORNIEREN: "Rechnung stornieren",
  RECHNUNG_BEZAHLEN: "offene Rechnung bezahlen",
  EINRICHTUNG_ANLEGEN: "Einrichtung eines Zahlungsmittels beginnen",
  ZAHLUNGSMITTEL_HINTERLEGEN: "Zahlungsmittel am Abo hinterlegen",
});

const AENDERBARE_ABOFELDER = new Set(["cancel_at_period_end", "cancel_at", "proration_behavior"]);
const ZEITPLAN_LOESBAR = new Set(["not_started", "active"]);
const STARTER_REST = 200;
const ABO_ZU_ENDE = new Set(["canceled", "incomplete_expired"]);

const fehler = (status, code, message) => Response.json({ error: { code, message } }, { status });

class FalschesExpand extends Error {}

function ausgeklappt(objekte, wert, teile) {
  if (wert === null) return null;
  if (Array.isArray(wert)) return wert.map((eintrag) => ausgeklappt(objekte, eintrag, teile));
  const objekt = typeof wert === "string" ? objekte.get(wert) : wert;
  if (!objekt) throw new FalschesExpand(`Testaufbau: ${wert} ist bei Stripe nicht hinterlegt`);
  const [feld, ...rest] = teile;
  if (feld === undefined) return objekt;
  const inhalt = feld in objekt ? objekt[feld] : objekt[AUF_WUNSCH]?.[feld];
  if (inhalt === undefined) throw new FalschesExpand(`This property cannot be expanded (${feld}).`);
  return { ...objekt, [feld]: ausgeklappt(objekte, inhalt, rest) };
}

function mitExpand(objekte, antwort, felder) {
  const pfade = [...felder].filter(([name]) => name.startsWith("expand[")).map(([, pfad]) => pfad.split("."));
  if (pfade.some((teile) => teile.length > HOECHSTTIEFE_EXPAND)) {
    return fehler(HTTP_FALSCHE_ANFRAGE, "property_expansion_max_depth", "You cannot expand more than 4 levels");
  }
  try {
    return Response.json(pfade.reduce((stand, teile) => ausgeklappt(objekte, stand, teile), antwort));
  } catch (err) {
    if (err instanceof FalschesExpand) return fehler(HTTP_FALSCHE_ANFRAGE, "parameter_invalid", err.message);
    throw err;
  }
}

const liste = (data) => ({ object: "list", data, has_more: false });

export function posten(preis, { id = "si_kunde", periode }) {
  return { id, object: "subscription_item", quantity: 1, price: preis, current_period_start: periode.beginn, current_period_end: periode.ende };
}

export function phase(preis, { beginn, ende }) {
  return { start_date: beginn, end_date: ende, items: [{ price: preis.id, quantity: 1 }] };
}

const abgelehnt = (message) => fehler(HTTP_FALSCHE_ANFRAGE, "invalid_request_error", message);

function ablehnungDerKuendigung(abo, felder) {
  const namen = [...felder.keys()].filter((name) => !name.startsWith("expand["));
  const unbekannt = namen.find((name) => !AENDERBARE_ABOFELDER.has(name));
  if (unbekannt) return `Received unknown parameter: ${unbekannt}`;
  if (ABO_ZU_ENDE.has(abo.status)) return "A canceled subscription can only update its cancellation_details and metadata.";
  if (abo.schedule) return `The subscription is managed by the subscription schedule ${abo.schedule}.`;
  if (felder.has("cancel_at") && felder.has("cancel_at_period_end")) return "Received both cancel_at and cancel_at_period_end parameters.";
  if (felder.get("cancel_at")) return "Testaufbau: ein neues festes Enddatum bildet die Attrappe nicht nach";
  return null;
}

function kuendigungAendern(abo, felder, verrechnungen) {
  const zumEnde = felder.get("cancel_at_period_end");
  const [laufenderPosten] = abo.items.data;
  if (zumEnde === "true") Object.assign(abo, { cancel_at_period_end: true, cancel_at: laufenderPosten.current_period_end, canceled_at: jetztS() });
  if (zumEnde === "false" && abo.cancel_at_period_end) Object.assign(abo, OHNE_KUENDIGUNG);
  if (!felder.has("cancel_at")) return;
  Object.assign(abo, OHNE_KUENDIGUNG);
  if (felder.get("proration_behavior") !== "none") verrechnungen.push(abo.id);
}

function zeitplanLoesen(zeitplan, abos) {
  if (!ZEITPLAN_LOESBAR.has(zeitplan.status)) return abgelehnt(`You cannot release a subscription schedule that is ${zeitplan.status}.`);
  for (const abo of abos) if (abo.schedule === zeitplan.id) abo.schedule = null;
  Object.assign(zeitplan, { status: "released", released_subscription: zeitplan.subscription, subscription: null });
  return Response.json(zeitplan);
}

function rechnungStornieren(rechnung, abos, hinterlegt) {
  if (rechnung.status !== "open") return abgelehnt(`You can only void open invoices. This invoice is ${rechnung.status}.`);
  const hindernis = zahlungAbbrechen(rechnung, hinterlegt);
  if (hindernis) return abgelehnt(hindernis);
  Object.assign(rechnung, { status: "void" });
  for (const abo of abos) if (abo.latest_invoice === rechnung.id) abo.pending_update = null;
  return Response.json(rechnung);
}

const rechnungszeile = (amount, proration) => ({
  object: "line_item",
  amount,
  currency: "eur",
  parent: { type: "subscription_item_details", subscription_item_details: { subscription_item: "si_kunde", proration } },
});
export const differenzzeile = (amount) => rechnungszeile(amount, true);
export const monatszeile = (preis) => rechnungszeile(preis.unit_amount, false);

function ablehnungDerWechselvorschau(abo, { posten: kennung, preis, verrechnung, zeitpunkt }) {
  const laufend = abo?.items.data.find(({ id }) => id === kennung);
  if (!laufend) return "Testaufbau: die Vorschau stellt keinen Posten des laufenden Abos um";
  if (!preis) return "No such price";
  if (verrechnung === "none") return "proration_date cannot be used with proration_behavior none";
  const inPeriode = Number(zeitpunkt) >= laufend.current_period_start && Number(zeitpunkt) < laufend.current_period_end;
  return /^\d+$/.test(zeitpunkt) && inPeriode ? null : "proration_date must be within the current subscription period";
}

function wechselvorschau(abo, wechsel, betrag) {
  const ablehnung = ablehnungDerWechselvorschau(abo, wechsel);
  if (ablehnung) return abgelehnt(ablehnung);
  const { zeilen = [differenzzeile(-STARTER_REST), differenzzeile(betrag.total + STARTER_REST)], weitere = false, ...rechnung } = betrag;
  const sofort = wechsel.verrechnung === "always_invoice";
  const lines = { ...liste(sofort ? zeilen : [...zeilen, monatszeile(wechsel.preis)]), has_more: weitere };
  const aufschlag = sofort ? 0 : wechsel.preis.unit_amount;
  return Response.json({ object: "invoice", currency: "eur", ...rechnung, amount_due: rechnung.amount_due + aufschlag, lines });
}

async function hoechstensEinmal(gemerkt, { schluessel, anfrage }, antworten) {
  if (!schluessel) return antworten();
  const bisher = gemerkt.get(schluessel);
  if (bisher && bisher.anfrage !== anfrage) {
    return Response.json({ error: { type: "idempotency_error", message: "Keys for idempotent requests can only be used with the same parameters" } }, { status: HTTP_FALSCHE_ANFRAGE });
  }
  const einzige = async () => {
    const antwort = await antworten();
    return { inhalt: await antwort.json(), status: antwort.status };
  };
  if (!bisher) gemerkt.set(schluessel, { anfrage, ergebnis: einzige() });
  const { inhalt, status } = await gemerkt.get(schluessel).ergebnis;
  return Response.json(inhalt, { status });
}

const nurMerkmale = (felder) => {
  const namen = [...felder.keys()].filter((name) => !name.startsWith("expand["));
  return namen.length > 0 && namen.every((name) => /^metadata\[[^\]]+\]$/.test(name));
};

function merkmaleSetzen(abo, felder) {
  const merkmale = new Map(Object.entries(abo.metadata));
  for (const [name, wert] of felder) {
    const merkmal = name.match(/^metadata\[([^\]]+)\]$/)?.[1];
    if (merkmal && wert === "") merkmale.delete(merkmal);
    else if (merkmal) merkmale.set(merkmal, wert);
  }
  Object.assign(abo, { metadata: Object.fromEntries(merkmale) });
}

function aboAendern(abo, felder, { hinterlegt, verrechnungen }) {
  const ablehnung = ablehnungDerKuendigung(abo, felder);
  if (ablehnung) return abgelehnt(ablehnung);
  kuendigungAendern(abo, felder, verrechnungen);
  return mitExpand(hinterlegt, abo, felder);
}

function merkmalFesthalten(abo, felder, hinterlegt) {
  merkmaleSetzen(abo, felder);
  if (abo.canceled_at) Object.assign(abo, { canceled_at: jetztS() });
  return mitExpand(hinterlegt, abo, felder);
}

const aendertTarif = (felder) => [...felder.keys()].some((name) => name.startsWith("items["));

export function stripeMitGedaechtnis({ stoerung = {}, naechsterBetrag = {}, wechselBetrag, zahlungen, einzuege, ...bestand }) {
  const [abos, rechnungen, objekte] = [bestand.abos, bestand.rechnungen, bestand.objekte].map((liste) => structuredClone(liste ?? []));
  const aufrufe = [];
  const verrechnungen = [];
  const hinterlegt = new Map([...abos, ...rechnungen, ...objekte].map((objekt) => [objekt.id, objekt]));
  const gemerkt = new Map();
  const betragZu = (zeitpunkt) => (typeof wechselBetrag === "function" ? wechselBetrag(Number(zeitpunkt)) : wechselBetrag);
  const kasse = wechselkasse({ hinterlegt, rechnungen, betragZu, zahlungen });
  const einzug = rechnungseinzug({ hinterlegt, abos, einzuege });
  const zeitplaene = zeitplanVerwaltung({ abos, hinterlegt, verrechnungen });
  const zahlungsmittel = zahlungsmittelVerwaltung(hinterlegt);
  const desKunden = (eintraege, felder) => eintraege.filter((eintrag) => eintrag.customer === felder.get("customer"));

  function vorschau(felder) {
    const [abo, zeitplan] = [felder.get("subscription"), felder.get("schedule")];
    if (Boolean(abo) === Boolean(zeitplan)) {
      return fehler(HTTP_FALSCHE_ANFRAGE, "parameter_invalid", "Exactly one of subscription or schedule is required");
    }
    const angabe = (name) => felder.get(`subscription_details[${name}`);
    if ([...felder.keys()].some((name) => name.startsWith("subscription_details["))) {
      const wechsel = {
        posten: angabe("items][0][id]"),
        preis: hinterlegt.get(angabe("items][0][price]")),
        verrechnung: angabe("proration_behavior]"),
        zeitpunkt: angabe("proration_date]"),
      };
      return wechselvorschau(abos.find(({ id }) => id === abo), wechsel, betragZu(wechsel.zeitpunkt));
    }
    const betrag = naechsterBetrag[abo ?? zeitplan];
    if (!betrag) return fehler(HTTP_NICHT_DA, "invoice_upcoming_none", "No upcoming invoices for customer");
    return Response.json({ object: "invoice", currency: "eur", ...betrag });
  }

  function lesen(pfad, felder) {
    if (pfad === ABOS) return [STRIPE_AUFRUF.ABO_LISTE, () => mitExpand(hinterlegt, liste(desKunden(abos, felder)), felder)];
    if (pfad === RECHNUNGEN) return [STRIPE_AUFRUF.RECHNUNGEN, () => mitExpand(hinterlegt, liste(rechnungsliste(rechnungen, felder)), felder)];
    const einzeln = { [ABOS]: STRIPE_AUFRUF.ABO, [RECHNUNGEN]: STRIPE_ZAHLUNGSAUFRUF.RECHNUNG, [ZAHLUNGEN]: STRIPE_ZAHLUNGSAUFRUF.ZAHLUNG };
    const trenner = pfad.lastIndexOf("/");
    const [basis, kennung] = [pfad.slice(0, trenner), pfad.slice(trenner + 1)];
    const [name, objekt] = [einzeln[basis], hinterlegt.get(kennung)];
    if (basis === EINRICHTUNGEN) {
      const gefunden = objekt?.object === "setup_intent";
      return [STRIPE_ZAHLUNGSAUFRUF.EINRICHTUNG, () => (gefunden ? mitExpand(hinterlegt, objekt, felder) : einrichtungFehlt(kennung))];
    }
    return name && objekt && [name, () => mitExpand(hinterlegt, objekt, felder)];
  }

  function tarifWechseln(abo, felder) {
    const ablehnung = kasse.umstellen(abo, felder);
    if (!ablehnung && abo.canceled_at) Object.assign(abo, { canceled_at: jetztS() });
    return ablehnung ? abgelehnt(ablehnung) : mitExpand(hinterlegt, abo, felder);
  }

  function aboSchreiben(abo, felder) {
    if (setztZahlungsmittel(felder)) return [STRIPE_AUFTRAG.ZAHLUNGSMITTEL_HINTERLEGEN, () => zahlungsmittel.amAboHinterlegen(abo, felder) ?? mitExpand(hinterlegt, abo, felder)];
    if (aendertTarif(felder)) return [STRIPE_AUFTRAG.TARIF_WECHSELN, () => tarifWechseln(abo, felder)];
    if (nurMerkmale(felder)) return [STRIPE_AUFTRAG.ABO_MERKMAL, () => merkmalFesthalten(abo, felder, hinterlegt)];
    return [STRIPE_AUFTRAG.ABO_AENDERN, () => aboAendern(abo, felder, { hinterlegt, verrechnungen })];
  }

  function schreiben(pfad, felder) {
    if (pfad === VORSCHAU) return [STRIPE_AUFRUF.VORSCHAU, () => vorschau(felder)];
    if (pfad === ZEITPLAENE) return [STRIPE_AUFTRAG.ZEITPLAN_ANLEGEN, () => zeitplaene.anlegen(felder)];
    if (pfad === EINRICHTUNGEN) return [STRIPE_AUFTRAG.EINRICHTUNG_ANLEGEN, () => zahlungsmittel.anlegen(felder)];
    const mit = (basis, ende = "") => [...hinterlegt.values()].find(({ id }) => pfad === `${basis}/${id}${ende}`);
    const [abo, zeitplan, rechnung] = [mit(ABOS), mit(ZEITPLAENE, "/release"), mit(RECHNUNGEN, "/void")];
    if (abo) return aboSchreiben(abo, felder);
    const zuBezahlen = mit(RECHNUNGEN, "/pay");
    if (zuBezahlen) return [STRIPE_AUFTRAG.RECHNUNG_BEZAHLEN, () => einzug.bezahlen(zuBezahlen, felder)];
    const phasen = mit(ZEITPLAENE);
    if (phasen) return [STRIPE_AUFTRAG.ZEITPLAN_AENDERN, () => zeitplaene.aendern(phasen, felder)];
    if (zeitplan) return [STRIPE_AUFTRAG.ZEITPLAN_LOESEN, () => zeitplanLoesen(zeitplan, abos)];
    return rechnung && [STRIPE_AUFTRAG.RECHNUNG_STORNIEREN, () => rechnungStornieren(rechnung, abos, hinterlegt)];
  }

  async function fetchAttrappe(adresse, optionen = {}) {
    const ziel = new URL(String(adresse));
    const methode = optionen.method ?? "GET";
    const felder = methode === "GET" ? ziel.searchParams : new URLSearchParams(String(optionen.body ?? ""));
    const wege = { GET: lesen, POST: schreiben };
    const treffer = wege[methode]?.(ziel.pathname, felder);
    const [name, ausfuehren] = treffer || [null, () => fehler(HTTP_NICHT_DA, "resource_missing", "Unrecognized request URL")];
    const anfrage = { schluessel: methode === "POST" && new Headers(optionen.headers).get("Idempotency-Key"), anfrage: `${ziel.pathname}?${felder}` };
    const antworten = () => hoechstensEinmal(gemerkt, anfrage, ausfuehren);
    aufrufe.push({ name, methode, pfad: ziel.pathname, felder });
    return stoerung[name] ? stoerung[name](adresse, optionen, antworten) : antworten();
  }

  return {
    aufrufe,
    verrechnungen,
    fetchAttrappe,
    wechselrechnungen: kasse.wechselrechnungen,
    angelegteZeitplaene: zeitplaene.angelegte,
    naechstePeriode: () => abos.forEach(zeitplaene.naechstePeriode),
    zahlungsmittelEingeben: zahlungsmittel.eingeben,
    zahlungAbschliessen: kasse.zahlungAbschliessen,
    eingezogen: einzug.eingezogen,
    monatszahlungAbschliessen: einzug.monatszahlungAbschliessen,
    selbstEinziehen: einzug.selbstEinziehen,
    objekt: (kennung) => hinterlegt.get(kennung),
    schreibzugriffe: () => aufrufe.filter(({ methode, name }) => methode !== "GET" && name !== STRIPE_AUFRUF.VORSCHAU),
  };
}
