import { antwortetNie } from "../gemeinsam/kurze-antwortfrist.mjs";

const HTTP_OK = 200;
const HTTP_FACHLICH_ABGELEHNT = 422;
const HTTP_DIENST_GESTOERT = 503;
const SUCHPFAD = "/v2/available_phone_numbers";
const BESTELLPFAD = "/v2/number_orders";
const NUMMERNPFAD = "/v2/phone_numbers";
const REFERENZ_FILTER = "filter[customer_reference]";

export const BESTELLSTATUS = Object.freeze({ ERFOLG: "success", OFFEN: "pending", GESCHEITERT: "failure" });
export const BESTELLANTWORT = Object.freeze({ OK: "ok", VERLOREN: "verloren", ABGELEHNT: "abgelehnt", STOERUNG: "stoerung" });
export const NUMMERNAUFLOESUNG = Object.freeze({ OK: "ok", HAENGT: "haengt" });

export const kundenreferenz = (numberId) => `hermes-${numberId}`;

function antwort(status, body) {
  return Promise.resolve({
    ok: status < 400,
    status,
    headers: new Headers(),
    json: async () => body,
    text: async () => JSON.stringify(body),
  });
}

function alsBestellung(auftrag, stelle) {
  return {
    id: `ord_${stelle + 1}`,
    record_type: "number_order",
    status: auftrag.status,
    customer_reference: auftrag.referenz,
    phone_numbers: [{ id: `ordpn_${stelle + 1}`, phone_number: auftrag.e164, status: auftrag.status }],
  };
}

export function telnyxMitBestellungen({ e164, providerNumberId = "pn_gekauft", vorhandene = [], kandidaten = [e164] }) {
  const attrappe = {
    bestellungen: [],
    nachfragen: [],
    auftraege: vorhandene.map((auftrag) => ({ ...auftrag })),
    bestellantwort: BESTELLANTWORT.OK,
    stoerungsstatus: HTTP_DIENST_GESTOERT,
    angelegtTrotzStoerung: false,
    nummernaufloesung: NUMMERNAUFLOESUNG.OK,
  };
  const bestellen = (url, init) => {
    const koerper = JSON.parse(init.body);
    attrappe.bestellungen.push({ headers: init.headers ?? {}, koerper });
    if (attrappe.bestellantwort === BESTELLANTWORT.ABGELEHNT)
      return antwort(HTTP_FACHLICH_ABGELEHNT, { errors: [{ code: "10001", title: "abgelehnt" }] });
    const auftrag = { referenz: koerper.customer_reference, status: BESTELLSTATUS.ERFOLG, e164: koerper.phone_numbers[0].phone_number };
    if (attrappe.bestellantwort === BESTELLANTWORT.STOERUNG) {
      if (attrappe.angelegtTrotzStoerung) attrappe.auftraege.push(auftrag);
      return antwort(attrappe.stoerungsstatus, { errors: [{ code: "10007", title: "gestoert" }] });
    }
    attrappe.auftraege.push(auftrag);
    if (attrappe.bestellantwort === BESTELLANTWORT.VERLOREN) return antwortetNie(url, init);
    return antwort(HTTP_OK, { data: alsBestellung(auftrag, attrappe.auftraege.length - 1) });
  };
  const nachfragen = (adresse) => {
    const referenz = adresse.searchParams.get(REFERENZ_FILTER);
    attrappe.nachfragen.push(referenz);
    const treffer = attrappe.auftraege
      .map(alsBestellung)
      .filter((bestellung) => bestellung.customer_reference === referenz);
    return antwort(HTTP_OK, { data: treffer });
  };
  const nummernId = (url, init, adresse) => {
    if (attrappe.nummernaufloesung === NUMMERNAUFLOESUNG.HAENGT) return antwortetNie(url, init);
    const gesucht = adresse.searchParams.get("filter[phone_number]");
    return antwort(HTTP_OK, { data: [{ id: providerNumberId, phone_number: gesucht }] });
  };
  attrappe.fetchImpl = (url, init = {}) => {
    const adresse = new URL(String(url));
    if (adresse.pathname === SUCHPFAD)
      return antwort(HTTP_OK, { data: kandidaten.map((kandidat) => ({ phone_number: kandidat })) });
    if (adresse.pathname === BESTELLPFAD && init.method === "POST") return bestellen(url, init);
    if (adresse.pathname === BESTELLPFAD) return nachfragen(adresse);
    if (adresse.pathname === NUMMERNPFAD && (init.method ?? "GET") === "GET") return nummernId(url, init, adresse);
    return antwort(HTTP_OK, { data: {} });
  };
  return attrappe;
}
