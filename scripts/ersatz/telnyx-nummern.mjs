import { randomUUID } from "node:crypto";

import { antworteJson, HOECHSTENS_EINTRAEGE, HOECHSTENS_KUNDEN, HTTP_NICHT_GEFUNDEN, HTTP_OK, HTTP_UNGUELTIG, HTTP_ZU_VIELE, jsonVon, musterVon, weg } from "./hilfe.mjs";

const VORWAHLEN = Object.freeze({ DE: "+49", AT: "+43", CH: "+41", GB: "+44", US: "+1", FR: "+33", NL: "+31" });
const STANDARD_LAND = "DE";
const NUMMERNART = "local";
const STANDARD_SEITENGROESSE = 250;
const NUMMER_UNTEN = 100_000_000;
const NUMMERN_JE_LAND = 900_000_000;
const NANP_BLOCK_UNTEN = 200;
const NANP_BLOECKE = 800;
const LEITUNGEN_JE_BLOCK = 10_000;
const LEITUNG_STELLEN = 4;
const MS_JE_NUMMER = 2;
const SUCHE_HOECHSTENS = 50;
const ERFOLG = "success";
const FEHLER = "failure";
const NUMMER_VORLAGE = "/v2/phone_numbers/{id}";
const NUMMERN_MUSTER = musterVon(NUMMER_VORLAGE);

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

const nanpBlock = (stelle) => String(NANP_BLOCK_UNTEN + (stelle % NANP_BLOECKE));

function nanpTeilnehmer(stelle) {
  const block = Math.floor(stelle / LEITUNGEN_JE_BLOCK);
  const leitung = String(stelle % LEITUNGEN_JE_BLOCK).padStart(LEITUNG_STELLEN, "0");
  return `${nanpBlock(Math.floor(block / NANP_BLOECKE))}${nanpBlock(block)}${leitung}`;
}

const teilnehmer = (land, stelle) => (land === "US" ? nanpTeilnehmer(stelle) : String(NUMMER_UNTEN + (stelle % NUMMERN_JE_LAND)));

const landVon = (e164) => Object.keys(VORWAHLEN).find((land) => e164.startsWith(VORWAHLEN[land])) ?? STANDARD_LAND;

const nummernSatz = ({ id, e164, verbindung, jetzt }) => ({
  id,
  record_type: "phone_number",
  phone_number: e164,
  status: "active",
  connection_id: verbindung ?? null,
  country_iso_alpha2: landVon(e164),
  phone_number_type: NUMMERNART,
  tags: [],
  external_pin: null,
  deletion_lock_enabled: false,
  purchased_at: jetzt,
  created_at: jetzt,
});

export function erzeugeNummern() {
  const nummern = new Map();
  const bestellungen = new Map();
  let naechsteStelle = Math.floor(Date.now() / MS_JE_NUMMER);

  const freieNummer = (land) => {
    const stelle = naechsteStelle;
    naechsteStelle += 1;
    return `${VORWAHLEN[land] ?? VORWAHLEN[STANDARD_LAND]}${teilnehmer(land, stelle)}`;
  };

  const suche = (abfrage, antwort) => {
    const land = abfrage.get("filter[country_code]") ?? STANDARD_LAND;
    const anzahl = Math.min(Math.max(Number(abfrage.get("filter[limit]")) || 1, 1), SUCHE_HOECHSTENS);
    const data = Array.from({ length: anzahl }, () => ({ phone_number: freieNummer(land), record_type: "available_phone_number" }));
    antworteJson(antwort, HTTP_OK, { data, meta: { total_results: anzahl } });
  };

  const kaufe = (e164, verbindung, jetzt) => {
    if ([...nummern.values()].some((eintrag) => eintrag.phone_number === e164)) return FEHLER;
    const id = `pn_${randomUUID()}`;
    nummern.set(id, nummernSatz({ id, e164, verbindung, jetzt }));
    return ERFOLG;
  };

  const bestelle = (koerper, antwort) => {
    const e164 = koerper.phone_numbers?.[0]?.phone_number;
    if (typeof e164 !== "string" || !e164) return antworteJson(antwort, HTTP_UNGUELTIG, { errors: [{ title: "phone_numbers fehlt" }] });
    if (nummern.size >= HOECHSTENS_KUNDEN) return antworteJson(antwort, HTTP_ZU_VIELE, { errors: [{ title: "Ersatz: Bestand voll" }] });
    const jetzt = new Date().toISOString();
    const status = kaufe(e164, koerper.connection_id, jetzt);
    const bestellung = { id: randomUUID(), status, customer_reference: koerper.customer_reference ?? undefined, phone_numbers: [{ phone_number: e164 }], created_at: jetzt };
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
    wege: [...[...GET_PFADE].map((pfad) => weg("GET", pfad)), weg("POST", PFADE.bestellungen), weg("POST", PFADE.sms), weg("DELETE", NUMMER_VORLAGE)],
    behandle({ methode, pfad, abfrage, roh, antwort }) {
      if (methode === "GET") return lesePfade.get(pfad)(abfrage, antwort);
      if (methode === "DELETE") return gibFrei(NUMMERN_MUSTER.exec(pfad)[1], antwort);
      if (pfad === PFADE.bestellungen) return bestelle(jsonVon(roh), antwort);
      return antworteJson(antwort, HTTP_OK, { data: { id: randomUUID(), record_type: "message" } });
    },
  };
}
