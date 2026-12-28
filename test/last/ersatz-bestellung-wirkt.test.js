import assert from "node:assert/strict";
import test from "node:test";

import { starteNachbau } from "../gemeinsam/nachbau.js";
import { offeneAnfragenBis, ZUGANGS_KOPF } from "./ersatz-starten.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const KASSEN = Object.freeze({ methode: "POST", pfad: "/v1/checkout/sessions" });
const KASSE = Object.freeze({ methode: "POST", pfad: "/v1/checkout/sessions/{session}" });
const MAILVERSAND = Object.freeze({ methode: "POST", pfad: "/v3/smtp/email" });
const STRIPE_FEHLER = JSON.stringify({ error: { type: "api_error", message: "Stripe ist gestört" } });

const sendeFormular = (nachbau, pfad, { felder, signal }) => nachbau.hole(pfad, { method: "POST", headers: ZUGANGS_KOPF, body: new URLSearchParams(felder), signal });

async function liesVonStripe(nachbau, pfad) {
  const antwort = await nachbau.hole(pfad, { headers: ZUGANGS_KOPF });
  const text = await antwort.text();
  assert.equal(antwort.status, 200, `GET ${pfad} bekam: ${text}`);
  return JSON.parse(text);
}

const oeffneKasse = (nachbau, kunde) => sendeFormular(nachbau, KASSEN.pfad, { felder: { ui_mode: "elements", customer: kunde } });

async function neueKasse(nachbau) {
  const antwort = await oeffneKasse(nachbau, "cus_mit_kasse");
  const text = await antwort.text();
  assert.equal(antwort.status, 200, `der Nachbau öffnet eine Kasse, bekam: ${text}`);
  return JSON.parse(text).id;
}

const setzeMerkmale = (nachbau, kasse, formular) => sendeFormular(nachbau, `${KASSEN.pfad}/${kasse}`, formular);

async function statusBeimSetzen(nachbau, kasse, felder) {
  const antwort = await setzeMerkmale(nachbau, kasse, { felder });
  await antwort.arrayBuffer();
  return antwort.status;
}

const merkmaleVon = async (nachbau, kasse) => (await liesVonStripe(nachbau, `${KASSEN.pfad}/${kasse}`)).metadata;

const kassenVon = async (nachbau, kunde) => (await liesVonStripe(nachbau, `${KASSEN.pfad}?customer=${kunde}`)).data.map(({ id }) => id);

test("Ersatz-Server: mit wirkt sofort bekommt der Aufrufer den bestellten Fehler, und sein Auftrag ist trotzdem ausgeführt", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  const kasse = await neueKasse(nachbau);
  await nachbau.bestelle({ ...KASSE, status: 500, inhalt: STRIPE_FEHLER, wirkt: "sofort" });
  const antwort = await setzeMerkmale(nachbau, kasse, { felder: { "metadata[kasse]": "bereit" } });
  assert.deepEqual({ status: antwort.status, inhalt: await antwort.text() }, { status: 500, inhalt: STRIPE_FEHLER });
  assert.deepEqual(await merkmaleVon(nachbau, kasse), { kasse: "bereit" });
});

test("Ersatz-Server: mit ausbleibt und wirkt sofort ist der Auftrag ausgeführt, während der Aufrufer bis zu seinem Abbruch keine Antwort bekommt", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  const kasse = await neueKasse(nachbau);
  await nachbau.bestelle({ ...KASSE, ausbleibt: true, wirkt: "sofort" });
  const abbruch = new AbortController();
  const ohneAntwort = assert.rejects(setzeMerkmale(nachbau, kasse, { felder: { "metadata[kasse]": "bereit" }, signal: abbruch.signal }), { name: "AbortError" }, "der Aufrufer bekommt bis zu seinem Abbruch keine Antwort");
  await nachbau.warteAufAnfragen(t, KASSE);
  assert.deepEqual(await merkmaleVon(nachbau, kasse), { kasse: "bereit" });
  abbruch.abort();
  await ohneAntwort;
});

test("Ersatz-Server: wird eine ausbleibende Antwort mit wirkt sofort zurückgenommen, bekommt der wartende Aufrufer die Antwort der ersten Ausführung, und der Auftrag läuft kein zweites Mal", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  const bestellung = await nachbau.bestelle({ ...KASSEN, ausbleibt: true, wirkt: "sofort" });
  const gehalten = oeffneKasse(nachbau, "cus_wartet");
  await nachbau.warteAufAnfragen(t, KASSEN);
  const vorher = await kassenVon(nachbau, "cus_wartet");
  assert.equal(vorher.length, 1, "die Kasse ist schon offen, während der Aufrufer wartet");
  await nachbau.nimmZurueck(bestellung);
  const antwort = await gehalten;
  assert.deepEqual({ status: antwort.status, kasse: (await antwort.json()).id }, { status: 200, kasse: vorher[0] });
  assert.deepEqual(await kassenVon(nachbau, "cus_wartet"), vorher, "es bleibt bei der einen Kasse");
});

test("Ersatz-Server: mit wirkt beim_zuruecknehmen wird der Auftrag eines abgebrochenen Aufrufers erst beim Zurücknehmen der Bestellung ausgeführt", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  const kasse = await neueKasse(nachbau);
  const ruhe = (await nachbau.status()).offeneAnfragen;
  const bestellung = await nachbau.bestelle({ ...KASSE, ausbleibt: true, wirkt: "beim_zuruecknehmen" });
  const abbruch = new AbortController();
  const abgebrochen = assert.rejects(setzeMerkmale(nachbau, kasse, { felder: { "metadata[kasse]": "bereit" }, signal: abbruch.signal }), { name: "AbortError" });
  await nachbau.warteAufAnfragen(t, KASSE);
  abbruch.abort();
  await abgebrochen;
  await offeneAnfragenBis(nachbau, ruhe);
  assert.deepEqual(await merkmaleVon(nachbau, kasse), {}, "vor dem Zurücknehmen ist nichts gespeichert");
  await nachbau.nimmZurueck(bestellung);
  assert.deepEqual(await merkmaleVon(nachbau, kasse), { kasse: "bereit" }, "nach dem Zurücknehmen ist das Merkmal gespeichert");
});

test("Ersatz-Server: mit wirkt beim_zuruecknehmen bekommt ein noch wartender Aufrufer beim Zurücknehmen seine Antwort, und der Auftrag läuft genau einmal", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  const bestellung = await nachbau.bestelle({ ...KASSEN, ausbleibt: true, wirkt: "beim_zuruecknehmen" });
  const gehalten = oeffneKasse(nachbau, "cus_wartet");
  await nachbau.warteAufAnfragen(t, KASSEN);
  assert.deepEqual(await kassenVon(nachbau, "cus_wartet"), [], "vor dem Zurücknehmen gibt es keine Kasse");
  await nachbau.nimmZurueck(bestellung);
  const antwort = await gehalten;
  assert.equal(antwort.status, 200);
  assert.deepEqual(await kassenVon(nachbau, "cus_wartet"), [(await antwort.json()).id]);
});

test("Ersatz-Server: eine Bestellung mit feld trifft nur die Anfrage mit diesem Formularfeld, andere Anfragen auf demselben Weg verbrauchen sie nicht", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  const kasse = await neueKasse(nachbau);
  await nachbau.bestelle({ ...KASSE, status: 500, feld: "metadata[kasse]" });
  assert.equal(await statusBeimSetzen(nachbau, kasse, { "metadata[notiz]": "metadata[kasse]" }), 200, "der Name nur als Wert eines anderen Feldes zählt nicht");
  assert.equal(await statusBeimSetzen(nachbau, kasse, { "metadata[notiz]": "neu", "metadata[kasse]": "bereit" }), 500, "die Anfrage mit dem Feld bekommt die bestellte Antwort");
  assert.equal(await statusBeimSetzen(nachbau, kasse, { "metadata[kasse]": "bereit" }), 200, "danach ist die Bestellung verbraucht");
});

test("Ersatz-Server: eine Bestellung mit enthaelt trifft nur die Mail an diesen Empfänger, Mails an andere verbrauchen sie nicht", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  const verschicke = async (empfaenger) => {
    const antwort = await nachbau.hole(MAILVERSAND.pfad, { method: "POST", body: JSON.stringify({ to: [{ email: empfaenger }], subject: "Test", textContent: "Test" }) });
    await antwort.text();
    return antwort.status;
  };
  await nachbau.bestelle({ ...MAILVERSAND, status: 500, enthaelt: "erika@kunde.example" });
  assert.equal(await verschicke("max@kunde.example"), 201, "die Mail an einen anderen geht raus");
  assert.equal(await verschicke("erika@kunde.example"), 500, "die Mail an diesen Empfänger bekommt die bestellte Antwort");
  assert.equal(await verschicke("erika@kunde.example"), 201, "danach ist die Bestellung verbraucht");
});
