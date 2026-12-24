const ABOS = "/v1/subscriptions";
const RECHNUNGEN = "/v1/invoices";
const VORSCHAU = "/v1/invoices/create_preview";
const HOECHSTTIEFE_EXPAND = 4;
const HTTP_FALSCHE_ANFRAGE = 400;
const HTTP_NICHT_DA = 404;

export const STRIPE_AUFRUF = Object.freeze({
  ABO_LISTE: "Liste der Abos",
  ABO: "einzelnes Abo",
  RECHNUNGEN: "Liste der Rechnungen",
  VORSCHAU: "Vorschau der nächsten Rechnung",
});

const fehler = (status, code, message) => Response.json({ error: { code, message } }, { status });

class FalschesExpand extends Error {}

function ausgeklappt(objekte, wert, teile) {
  if (wert === null) return null;
  if (Array.isArray(wert)) return wert.map((eintrag) => ausgeklappt(objekte, eintrag, teile));
  const objekt = typeof wert === "string" ? objekte.get(wert) : wert;
  if (!objekt) throw new FalschesExpand(`Testaufbau: ${wert} ist bei Stripe nicht hinterlegt`);
  const [feld, ...rest] = teile;
  if (feld === undefined) return objekt;
  if (!(feld in objekt)) throw new FalschesExpand(`This property cannot be expanded (${feld}).`);
  return { ...objekt, [feld]: ausgeklappt(objekte, objekt[feld], rest) };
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

export function stripeMitGedaechtnis({ abos = [], rechnungen = [], objekte = [], naechsterBetrag = {}, stoerung = {} }) {
  const aufrufe = [];
  const hinterlegt = new Map([...abos, ...objekte].map((objekt) => [objekt.id, objekt]));
  const desKunden = (eintraege, felder) => eintraege.filter((eintrag) => eintrag.customer === felder.get("customer"));

  function vorschau(felder) {
    const [abo, zeitplan] = [felder.get("subscription"), felder.get("schedule")];
    if (Boolean(abo) === Boolean(zeitplan)) {
      return fehler(HTTP_FALSCHE_ANFRAGE, "parameter_invalid", "Exactly one of subscription or schedule is required");
    }
    const betrag = naechsterBetrag[abo ?? zeitplan];
    if (!betrag) return fehler(HTTP_NICHT_DA, "invoice_upcoming_none", "No upcoming invoices for customer");
    return Response.json({ object: "invoice", currency: "eur", ...betrag });
  }

  function lesen(pfad, felder) {
    if (pfad === ABOS) return [STRIPE_AUFRUF.ABO_LISTE, () => mitExpand(hinterlegt, liste(desKunden(abos, felder)), felder)];
    if (pfad === RECHNUNGEN) return [STRIPE_AUFRUF.RECHNUNGEN, () => mitExpand(hinterlegt, liste(desKunden(rechnungen, felder)), felder)];
    const abo = abos.find((eintrag) => pfad === `${ABOS}/${eintrag.id}`);
    return abo && [STRIPE_AUFRUF.ABO, () => mitExpand(hinterlegt, abo, felder)];
  }

  async function fetchAttrappe(adresse, optionen = {}) {
    const ziel = new URL(String(adresse));
    const methode = optionen.method ?? "GET";
    const felder = methode === "GET" ? ziel.searchParams : new URLSearchParams(String(optionen.body ?? ""));
    const istVorschau = methode === "POST" && ziel.pathname === VORSCHAU;
    const treffer = istVorschau ? [STRIPE_AUFRUF.VORSCHAU, () => vorschau(felder)] : methode === "GET" && lesen(ziel.pathname, felder);
    const [name, antworten] = treffer || [null, () => fehler(HTTP_NICHT_DA, "resource_missing", "Unrecognized request URL")];
    aufrufe.push({ name, methode, pfad: ziel.pathname, felder });
    return stoerung[name] ? stoerung[name](adresse, optionen) : antworten();
  }

  return { aufrufe, fetchAttrappe };
}
