import { randomInt, randomUUID } from "node:crypto";

import { antworteJson, HOECHSTENS_EINTRAEGE, HTTP_NICHT_GEFUNDEN, HTTP_OK, HTTP_UNGUELTIG, HTTP_ZU_VIELE, jsonVon } from "./hilfe.mjs";

const VORWAHLEN = Object.freeze({ DE: "+49", AT: "+43", CH: "+41", GB: "+44", US: "+1", FR: "+33", NL: "+31" });
const STANDARD_LAND = "DE";
const STANDARD_SEITENGROESSE = 250;
const NUMMER_UNTEN = 100_000_000;
const NUMMER_OBEN = 1_000_000_000;
const NANP_ANFANG_UNTEN = 2;
const NANP_ANFANG_OBEN = 10;
const NANP_STELLEN = 100;
const LEITUNG_OBEN = 10_000;
const LEITUNG_STELLEN = 4;
const SUCHE_HOECHSTENS = 50;
const ERFOLG = "success";
const FEHLER = "failure";
const NUMMERN_MUSTER = /^\/v2\/phone_numbers\/([^/]+)$/;

const PFADE = Object.freeze({
  suche: "/v2/available_phone_numbers",
  bestellungen: "/v2/number_orders",
  nummern: "/v2/phone_numbers",
  detail: "/v2/detail_records",
  rechnungen: "/v2/invoices",
  sms: "/v2/messages",
});

const GET_PFADE = new Set([PFADE.suche, PFADE.bestellungen, PFADE.nummern, PFADE.detail, PFADE.rechnungen]);

function seite(liste, abfrage) {
  const groesse = Math.min(Math.max(Number(abfrage.get("page[size]")) || STANDARD_SEITENGROESSE, 1), STANDARD_SEITENGROESSE);
  const nummer = Math.max(Number(abfrage.get("page[number]")) || 1, 1);
  const meta = { total_pages: Math.max(1, Math.ceil(liste.length / groesse)), page_number: nummer, page_size: groesse, total_results: liste.length };
  return { data: liste.slice((nummer - 1) * groesse, nummer * groesse), meta };
}

const nanpBlock = () => String(randomInt(NANP_ANFANG_UNTEN, NANP_ANFANG_OBEN) * NANP_STELLEN + randomInt(0, NANP_STELLEN));
const nanpLeitung = () => String(randomInt(0, LEITUNG_OBEN)).padStart(LEITUNG_STELLEN, "0");
const teilnehmer = (land) => (land === "US" ? `${nanpBlock()}${nanpBlock()}${nanpLeitung()}` : String(randomInt(NUMMER_UNTEN, NUMMER_OBEN)));

export function erzeugeNummern() {
  const nummern = new Map();
  const bestellungen = new Map();
  let smsZaehler = 0;

  const suche = (abfrage, antwort) => {
    const land = abfrage.get("filter[country_code]") ?? STANDARD_LAND;
    const anzahl = Math.min(Math.max(Number(abfrage.get("filter[limit]")) || 1, 1), SUCHE_HOECHSTENS);
    const vorwahl = VORWAHLEN[land] ?? VORWAHLEN[STANDARD_LAND];
    const data = Array.from({ length: anzahl }, () => ({ phone_number: `${vorwahl}${teilnehmer(land)}`, record_type: "available_phone_number" }));
    antworteJson(antwort, HTTP_OK, { data, meta: { total_results: anzahl } });
  };

  const kaufe = (e164, verbindung, jetzt) => {
    if ([...nummern.values()].some((eintrag) => eintrag.phone_number === e164)) return FEHLER;
    const id = `pn_${randomUUID()}`;
    nummern.set(id, { id, record_type: "phone_number", phone_number: e164, status: "active", connection_id: verbindung ?? null, purchased_at: jetzt, created_at: jetzt });
    return ERFOLG;
  };

  const bestelle = (koerper, antwort) => {
    const e164 = koerper.phone_numbers?.[0]?.phone_number;
    if (typeof e164 !== "string" || !e164) return antworteJson(antwort, HTTP_UNGUELTIG, { errors: [{ title: "phone_numbers fehlt" }] });
    if (nummern.size >= HOECHSTENS_EINTRAEGE) return antworteJson(antwort, HTTP_ZU_VIELE, { errors: [{ title: "Ersatz: Bestand voll" }] });
    const jetzt = new Date().toISOString();
    const status = kaufe(e164, koerper.connection_id, jetzt);
    const bestellung = { id: `ord_${randomUUID()}`, status, customer_reference: koerper.customer_reference ?? null, phone_numbers: [{ phone_number: e164, status }], created_at: jetzt };
    if (bestellungen.size >= HOECHSTENS_EINTRAEGE) bestellungen.delete(bestellungen.keys().next().value);
    bestellungen.set(bestellung.id, bestellung);
    antworteJson(antwort, HTTP_OK, { data: bestellung });
  };

  const liesBestellungen = (abfrage, antwort) => {
    const referenz = abfrage.get("filter[customer_reference]");
    const liste = [...bestellungen.values()].filter((eintrag) => referenz === null || eintrag.customer_reference === referenz);
    antworteJson(antwort, HTTP_OK, seite(liste, abfrage));
  };

  const liesNummern = (abfrage, antwort) => {
    const gesucht = abfrage.get("filter[phone_number]");
    const liste = [...nummern.values()].filter((eintrag) => gesucht === null || eintrag.phone_number === gesucht);
    antworteJson(antwort, HTTP_OK, seite(liste, abfrage));
  };

  const gibFrei = (id, antwort) => {
    if (!nummern.delete(id)) return antworteJson(antwort, HTTP_NICHT_GEFUNDEN, { errors: [{ title: "Nummer unbekannt" }] });
    antworteJson(antwort, HTTP_OK, { data: { id, record_type: "phone_number", status: "deleted" } });
  };

  const leereSeite = (abfrage, antwort) => antworteJson(antwort, HTTP_OK, seite([], abfrage));

  const lesePfade = new Map([
    [PFADE.suche, suche],
    [PFADE.bestellungen, liesBestellungen],
    [PFADE.nummern, liesNummern],
    [PFADE.detail, leereSeite],
    [PFADE.rechnungen, leereSeite],
  ]);

  return {
    passt: (methode, pfad) =>
      (methode === "GET" && GET_PFADE.has(pfad)) ||
      (methode === "POST" && (pfad === PFADE.bestellungen || pfad === PFADE.sms)) ||
      (methode === "DELETE" && NUMMERN_MUSTER.test(pfad)),
    behandle({ methode, pfad, abfrage, roh, antwort }) {
      if (methode === "GET") return lesePfade.get(pfad)(abfrage, antwort);
      if (methode === "DELETE") return gibFrei(NUMMERN_MUSTER.exec(pfad)[1], antwort);
      if (pfad === PFADE.bestellungen) return bestelle(jsonVon(roh), antwort);
      smsZaehler += 1;
      return antworteJson(antwort, HTTP_OK, { data: { id: `msg_ersatz_${smsZaehler}`, record_type: "message" } });
    },
  };
}
