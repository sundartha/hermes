import assert from "node:assert/strict";
import test from "node:test";

import { ERSATZ_ZUGANG_FALSCH } from "../gemeinsam/erfundene-geheimnisse.js";
import { legeVieleAn, starteErsatz, ZUGANGS_KOPF } from "./ersatz-starten.js";

const ZEITGRENZE_MS = 60_000;
const HTTP_NICHT_BERECHTIGT = 401;
const HTTP_NICHT_UMGESETZT = 501;
const SUCHE_PFAD = "/v2/available_phone_numbers";
const BESTELLUNG_PFAD = "/v2/number_orders";
const NUMMERN_PFAD = "/v2/phone_numbers";
const DETAIL_PFAD = "/v2/detail_records";
const RECHNUNGEN_PFAD = "/v2/invoices";
const SMS_PFAD = "/v2/messages";
const DEUTSCHE_NUMMER = /^\+49\d{6,}$/;
const BESTELLT = "success";
const NICHT_BESTELLT = "failure";
const NUMMERN_SEITENGROESSE = "250";
const KOSTEN_SEITENGROESSE = "50";
const RECHNUNGEN_SEITENGROESSE = "12";
const KUNDEN_ERSTE_STUFE = 1000;
const KUNDEN_IM_GROESSTEN_ANSTURM = 5000;
const ERSTE_BESTANDSNUMMER = 4_930_100_000_000;

const istErfolg = (status) => status >= 200 && status < 300;

function alsJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function rufe(ersatz, pfad, { methode = "GET", koerper, kopf = ZUGANGS_KOPF } = {}) {
  const antwort = await ersatz.hole(pfad, {
    method: methode,
    headers: { "content-type": "application/json", ...kopf },
    body: koerper === undefined ? undefined : JSON.stringify(koerper),
  });
  const text = await antwort.text();
  return { status: antwort.status, json: alsJson(text), text };
}

function erwarteErfolgMitData(antwort, beschreibung) {
  assert.notEqual(antwort.status, HTTP_NICHT_UMGESETZT, `${beschreibung} ist vom Ersatz umgesetzt und antwortet nicht 501`);
  assert.ok(istErfolg(antwort.status), `${beschreibung} antwortet mit Zugang 2xx, bekam ${antwort.status} ${antwort.text}`);
  assert.ok(antwort.json && "data" in antwort.json, `${beschreibung} antwortet mit dem Feld data, bekam ${antwort.text}`);
  return antwort.json.data;
}

const andereNummer = (e164) => `${e164.slice(0, -1)}${e164.endsWith("1") ? "2" : "1"}`;

const abfrage = (pfad, werte) => `${pfad}?${new URLSearchParams(werte)}`;

function sucheNummern(ersatz) {
  return rufe(ersatz, `${SUCHE_PFAD}?filter[country_code]=DE&filter[features][]=voice&filter[limit]=1`);
}

async function freieNummer(ersatz) {
  const daten = erwarteErfolgMitData(await sucheNummern(ersatz), `GET ${SUCHE_PFAD}`);
  assert.ok(Array.isArray(daten) && daten.length >= 1, `die Suche liefert mindestens eine Nummer, bekam ${JSON.stringify(daten)}`);
  return daten[0].phone_number;
}

function bestelle(ersatz, { e164, referenz, kopf = ZUGANGS_KOPF }) {
  return rufe(ersatz, BESTELLUNG_PFAD, { methode: "POST", kopf, koerper: { phone_numbers: [{ phone_number: e164 }], customer_reference: referenz, connection_id: "conn_ersatz" } });
}

async function nummernListe(ersatz) {
  const antwort = await rufe(ersatz, abfrage(NUMMERN_PFAD, { "page[size]": NUMMERN_SEITENGROESSE, "page[number]": "1" }));
  const daten = erwarteErfolgMitData(antwort, `GET ${NUMMERN_PFAD}`);
  assert.ok(Array.isArray(daten), `GET ${NUMMERN_PFAD} liefert data als Liste, bekam ${antwort.text}`);
  return { daten, meta: antwort.json.meta };
}

async function nummerZu(ersatz, e164) {
  const antwort = await rufe(ersatz, abfrage(NUMMERN_PFAD, { "filter[phone_number]": e164 }));
  const daten = erwarteErfolgMitData(antwort, `GET ${NUMMERN_PFAD} mit filter[phone_number]`);
  assert.ok(Array.isArray(daten), `GET ${NUMMERN_PFAD} mit Filter liefert data als Liste, bekam ${antwort.text}`);
  return daten;
}

test("ERSATZ-TELNYX-1: die Nummernsuche liefert mit Zugang erfundene Nummern im angefragten Land in data", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const daten = erwarteErfolgMitData(await sucheNummern(ersatz), `GET ${SUCHE_PFAD}`);
  assert.ok(Array.isArray(daten) && daten.length >= 1, `die Suche liefert mindestens eine Nummer, bekam ${JSON.stringify(daten)}`);
  for (const eintrag of daten) assert.match(eintrag.phone_number ?? "", DEUTSCHE_NUMMER, `jede gefundene Nummer liegt im angefragten Land DE (+49), bekam ${JSON.stringify(eintrag)}`);
});

test("ERSATZ-TELNYX-2: eine bestellte Nummer erscheint in GET /v2/phone_numbers mit meta.total_pages, eine freigegebene nicht mehr", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const e164 = await freieNummer(ersatz);
  const vorher = await nummernListe(ersatz);
  assert.ok(Number.isInteger(vorher.meta?.total_pages) && vorher.meta.total_pages >= 1, `GET ${NUMMERN_PFAD} nennt meta.total_pages als ganze Zahl ab 1, bekam ${JSON.stringify(vorher.meta)}`);
  assert.equal(vorher.daten.some((eintrag) => eintrag.phone_number === e164), false, "vor der Bestellung steht die Nummer nicht in der Liste");

  const bestellung = erwarteErfolgMitData(await bestelle(ersatz, { e164, referenz: "kauf-ersatz-2" }), `POST ${BESTELLUNG_PFAD}`);
  assert.equal(bestellung.status, BESTELLT, `die Bestellung hat den Status ${BESTELLT}, bekam ${JSON.stringify(bestellung)}`);
  assert.equal(bestellung.phone_numbers?.[0]?.phone_number, e164, "die Bestellung nennt die bestellte Nummer in phone_numbers[0].phone_number");

  const nachher = await nummernListe(ersatz);
  assert.ok(Number.isInteger(nachher.meta?.total_pages) && nachher.meta.total_pages >= 1, `auch nach der Bestellung ist meta.total_pages eine ganze Zahl ab 1, bekam ${JSON.stringify(nachher.meta)}`);
  const eintrag = nachher.daten.find((kandidat) => kandidat.phone_number === e164);
  assert.ok(eintrag, `nach der Bestellung steht ${e164} in GET ${NUMMERN_PFAD}, bekam ${JSON.stringify(nachher.daten)}`);
  assert.ok(typeof eintrag.id === "string" && eintrag.id.length > 0, `der Eintrag hat eine Kennung id, bekam ${JSON.stringify(eintrag)}`);

  const freigabe = await rufe(ersatz, `${NUMMERN_PFAD}/${eintrag.id}`, { methode: "DELETE" });
  assert.ok(istErfolg(freigabe.status), `DELETE ${NUMMERN_PFAD}/{id} antwortet 2xx, bekam ${freigabe.status} ${freigabe.text}`);
  const zuletzt = await nummernListe(ersatz);
  assert.equal(zuletzt.daten.some((kandidat) => kandidat.phone_number === e164), false, "nach der Freigabe steht die Nummer nicht mehr in der Liste");
});

test("ERSATZ-TELNYX-3: GET /v2/phone_numbers mit filter[phone_number] liefert nur die gesuchte Nummer mit Kennung und Status", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const erste = await freieNummer(ersatz);
  erwarteErfolgMitData(await bestelle(ersatz, { e164: erste, referenz: "kauf-ersatz-3a" }), `POST ${BESTELLUNG_PFAD} fuer ${erste}`);
  const zweite = andereNummer(erste);
  erwarteErfolgMitData(await bestelle(ersatz, { e164: zweite, referenz: "kauf-ersatz-3b" }), `POST ${BESTELLUNG_PFAD} fuer ${zweite}`);
  const treffer = await nummerZu(ersatz, erste);
  assert.ok(treffer.length >= 1, `der Filter findet die bestellte Nummer ${erste}, bekam ${JSON.stringify(treffer)}`);
  assert.ok(treffer.every((eintrag) => eintrag.phone_number === erste), `der Filter liefert nur Eintraege mit phone_number ${erste}, bekam ${JSON.stringify(treffer)}`);
  assert.ok(typeof treffer[0].id === "string" && treffer[0].id.length > 0, `der Treffer hat eine Kennung id, bekam ${JSON.stringify(treffer[0])}`);
  assert.ok(typeof treffer[0].status === "string" && treffer[0].status.length > 0, `der Treffer hat einen Status, bekam ${JSON.stringify(treffer[0])}`);
});

test("ERSATZ-TELNYX-4: GET /v2/number_orders mit filter[customer_reference] liefert die Bestellung mit dieser Referenz", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const e164 = await freieNummer(ersatz);
  const referenz = "kauf-ersatz-4";
  erwarteErfolgMitData(await bestelle(ersatz, { e164, referenz }), `POST ${BESTELLUNG_PFAD}`);
  const antwort = await rufe(ersatz, abfrage(BESTELLUNG_PFAD, { "filter[customer_reference]": referenz }));
  const daten = erwarteErfolgMitData(antwort, `GET ${BESTELLUNG_PFAD}`);
  assert.ok(Array.isArray(daten), `GET ${BESTELLUNG_PFAD} liefert data als Liste, bekam ${antwort.text}`);
  const bestellung = daten.find((eintrag) => eintrag.customer_reference === referenz);
  assert.ok(bestellung, `die Bestellung mit customer_reference ${referenz} steht in der Antwort, bekam ${antwort.text}`);
  assert.equal(bestellung.status, BESTELLT, `die gelesene Bestellung hat den Status ${BESTELLT}`);
  assert.equal(bestellung.phone_numbers?.[0]?.phone_number, e164, "die gelesene Bestellung nennt die bestellte Nummer");
  const fremd = await rufe(ersatz, abfrage(BESTELLUNG_PFAD, { "filter[customer_reference]": "kauf-unbekannt" }));
  const fremdeDaten = erwarteErfolgMitData(fremd, `GET ${BESTELLUNG_PFAD} mit unbekannter Referenz`);
  assert.equal(fremdeDaten.some((eintrag) => eintrag.customer_reference === referenz), false, "eine andere Referenz liefert diese Bestellung nicht");
});

test("ERSATZ-TELNYX-5: Detail Records und Rechnungen antworten mit Zugang 2xx und einer Liste in data", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const detail = await rufe(ersatz, abfrage(DETAIL_PFAD, { "filter[record_type]": "call-control", "page[size]": KOSTEN_SEITENGROESSE, "page[number]": "1" }));
  assert.ok(Array.isArray(erwarteErfolgMitData(detail, `GET ${DETAIL_PFAD}`)), `GET ${DETAIL_PFAD} liefert data als Liste, bekam ${detail.text}`);
  const rechnungen = await rufe(ersatz, abfrage(RECHNUNGEN_PFAD, { sort: "-period_start", "page[size]": RECHNUNGEN_SEITENGROESSE }));
  assert.ok(Array.isArray(erwarteErfolgMitData(rechnungen, `GET ${RECHNUNGEN_PFAD}`)), `GET ${RECHNUNGEN_PFAD} liefert data als Liste, bekam ${rechnungen.text}`);
  assert.deepEqual((await ersatz.status()).unbekanntePfade, [], "Detail Records und Rechnungen zaehlen nicht als unbekannte Pfade");
});

test("ERSATZ-TELNYX-6: POST /v2/messages antwortet mit Zugang 2xx und data.id", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const daten = erwarteErfolgMitData(await rufe(ersatz, SMS_PFAD, { methode: "POST", koerper: { from: "+4930555000303", to: "+4915112340779", text: "Ihr Termin steht." } }), `POST ${SMS_PFAD}`);
  assert.ok(typeof daten?.id === "string" && daten.id.length > 0, `POST ${SMS_PFAD} nennt eine Kennung in data.id, bekam ${JSON.stringify(daten)}`);
});

test("ERSATZ-TELNYX-7: eine Bestellung ohne Bearer oder mit falschem Bearer antwortet 401 und legt keine Nummer an", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const e164 = await freieNummer(ersatz);
  for (const [fall, kopf] of [["ohne Bearer", {}], ["mit falschem Bearer", { authorization: `Bearer ${ERSATZ_ZUGANG_FALSCH}` }]]) {
    const antwort = await bestelle(ersatz, { e164, referenz: "kauf-ohne-zugang", kopf });
    assert.equal(antwort.status, HTTP_NICHT_BERECHTIGT, `POST ${BESTELLUNG_PFAD} ${fall} antwortet 401`);
  }
  assert.deepEqual(await nummerZu(ersatz, e164), [], "nach abgelehnten Bestellungen steht die Nummer nicht im Bestand");
});

test("ERSATZ-TELNYX-8: eine zweite Bestellung derselben Nummer scheitert mit Status failure, und nach der Freigabe der ersten Kennung bleibt keine Nummer uebrig", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const e164 = await freieNummer(ersatz);
  erwarteErfolgMitData(await bestelle(ersatz, { e164, referenz: "kauf-ersatz-8a" }), `erste POST ${BESTELLUNG_PFAD}`);
  const zweite = erwarteErfolgMitData(await bestelle(ersatz, { e164, referenz: "kauf-ersatz-8b" }), `zweite POST ${BESTELLUNG_PFAD}`);
  assert.equal(zweite.status, NICHT_BESTELLT, `die zweite Bestellung derselben Nummer hat den Status ${NICHT_BESTELLT}, bekam ${JSON.stringify(zweite)}`);
  const bestand = await nummerZu(ersatz, e164);
  assert.equal(bestand.length, 1, `nach zwei Bestellungen derselben Nummer steht sie genau einmal im Bestand, bekam ${JSON.stringify(bestand)}`);
  const freigabe = await rufe(ersatz, `${NUMMERN_PFAD}/${bestand[0].id}`, { methode: "DELETE" });
  assert.ok(istErfolg(freigabe.status), `DELETE ${NUMMERN_PFAD}/{id} der ersten Kennung antwortet 2xx, bekam ${freigabe.status} ${freigabe.text}`);
  assert.deepEqual(await nummerZu(ersatz, e164), [], "nach der Freigabe der ersten Kennung bleibt keine zweite Kennung fuer die Nummer uebrig");
});

const bestandsNummer = (kunde) => `+${ERSTE_BESTANDSNUMMER + kunde}`;

async function kaufeBestandsnummer(ersatz, kunde) {
  const antwort = await bestelle(ersatz, { e164: bestandsNummer(kunde), referenz: `kauf-bestand-${kunde}` });
  const bestellung = erwarteErfolgMitData(antwort, `die Bestellung der Nummer fuer Kunde ${kunde + 1}`);
  assert.equal(bestellung.status, BESTELLT, `Kunde ${kunde + 1} bekommt seine Nummer, bekam ${antwort.text}`);
}

test("ERSATZ-TELNYX-9: haben schon 1000 Kunden eine Nummer, bekommt auch der naechste eine, und die Nummer des ersten Kunden bleibt bestehen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  await legeVieleAn(KUNDEN_ERSTE_STUFE, (kunde) => kaufeBestandsnummer(ersatz, kunde));

  await kaufeBestandsnummer(ersatz, KUNDEN_ERSTE_STUFE);

  for (const kunde of [0, KUNDEN_ERSTE_STUFE]) {
    const treffer = await nummerZu(ersatz, bestandsNummer(kunde));
    assert.deepEqual(treffer.map((eintrag) => eintrag.phone_number), [bestandsNummer(kunde)], `die Nummer von Kunde ${kunde + 1} ist ueber filter[phone_number] zu finden`);
  }
});

test("ERSATZ-TELNYX-10: haben 5000 Kunden je eine Nummer bestellt, findet Hermes auch die Bestellung des ersten noch", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  await legeVieleAn(KUNDEN_IM_GROESSTEN_ANSTURM, (kunde) => kaufeBestandsnummer(ersatz, kunde));

  const gefunden = erwarteErfolgMitData(await rufe(ersatz, abfrage(BESTELLUNG_PFAD, { "filter[customer_reference]": "kauf-bestand-0" })), `GET ${BESTELLUNG_PFAD}`);

  assert.deepEqual(gefunden.map(({ customer_reference: referenz }) => referenz), ["kauf-bestand-0"]);
});
