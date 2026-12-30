import assert from "node:assert/strict";
import { after, test } from "node:test";

import { sendeStripeBestand, starteNachbau } from "../gemeinsam/nachbau.js";
import { VORPERIODE, kennungenVon, mitEingerichteterKarte, mitNeuerKarte, offeneRechnungVon, starterBestand, ueberfaelligerBestand } from "../gemeinsam/stripe-bestand.js";
import { ZUGANGS_KOPF } from "./ersatz-starten.js";

const nachbau = await starteNachbau({ after });

async function frage(pfad, felder) {
  const antwort = await nachbau.hole(pfad, { headers: ZUGANGS_KOPF, ...(felder && { method: "POST", body: new URLSearchParams(felder) }) });
  return { status: antwort.status, body: await antwort.json() };
}

async function lies(pfad) {
  const { status, body } = await frage(pfad);
  assert.equal(status, 200, `GET ${pfad} antwortet 200, bekam: ${JSON.stringify(body)}`);
  return body;
}

const rechnungPfad = (name) => `/v1/invoices/${kennungenVon(name).rechnung}`;
const bezahle = (name, felder) => frage(`${rechnungPfad(name)}/pay`, { payment_method: kennungenVon(name).neueKarte, off_session: "false", ...felder });
const ausgang = (name, zahlung) => ({ zahlungsausgaenge: [{ id: kennungenVon(name).rechnung, zahlung }] });
const legeUeberfaelligenAn = (name, bestand) => nachbau.legeStripeBestandAn(mitEingerichteterKarte(name, ueberfaelligerBestand(name, bestand)));

async function rechnungMitZahlung(name) {
  const { status, amount_paid: bezahlt, amount_remaining: offen, payments } = await lies(`${rechnungPfad(name)}?expand[]=payments.data.payment.payment_intent`);
  return { rechnung: { status, bezahlt, offen }, zahlungen: payments.data.map(({ payment }) => payment.payment_intent) };
}

const aboStatus = async (name) => (await lies(`/v1/subscriptions/${kennungenVon(name).abo}`)).status;
const BEZAHLT = Object.freeze({ status: "paid", bezahlt: 594, offen: 0 });
const OFFEN = Object.freeze({ status: "open", bezahlt: 0, offen: 594 });

for (const status of ["past_due", "unpaid"]) {
  test(`Eine offene Rechnung bezahlen, das Abo steht auf ${status}: sie ist mit dem genannten Zahlungsmittel bezahlt, und das Abo ist wieder aktiv`, async () => {
    const name = `gelingt_${status}`;
    await legeUeberfaelligenAn(name, { abo: { status } });

    const { status: antwort, body } = await bezahle(name);

    assert.deepEqual({ antwort, rechnung: body.status }, { antwort: 200, rechnung: "paid" });
    const { rechnung, zahlungen } = await rechnungMitZahlung(name);
    assert.deepEqual(rechnung, BEZAHLT);
    assert.deepEqual(zahlungen.map((zahlung) => [zahlung.status, zahlung.payment_method]), [["succeeded", kennungenVon(name).neueKarte]]);
    assert.equal(await aboStatus(name), "active");
  });
}

test("Eine ältere Rechnung bezahlen, während die letzte des Abos offen ist: das Abo bleibt überfällig", async () => {
  const letzte = offeneRechnungVon("aeltere", { id: "in_letzte" });
  const aeltere = offeneRechnungVon("aeltere", { created: VORPERIODE.beginn });
  await legeUeberfaelligenAn("aeltere", { abo: { latest_invoice: "in_letzte" }, rechnungen: [letzte, aeltere] });

  assert.equal((await bezahle("aeltere")).status, 200);
  assert.equal(await aboStatus("aeltere"), "past_due");
});

for (const { fall, zahlung, felder, code, beiStripe } of [
  { fall: "die Karte wird abgelehnt", zahlung: "abgelehnt", code: "card_declined", beiStripe: "requires_payment_method" },
  { fall: "die Bank verlangt eine Freigabe", zahlung: "freigabe", code: "invoice_payment_intent_requires_action", beiStripe: "requires_action" },
  { fall: "die Bank verlangt eine Freigabe, aber laut Auftrag ist der Kunde nicht da", zahlung: "freigabe", felder: { off_session: "true" }, code: "authentication_required", beiStripe: "requires_payment_method" },
]) {
  test(`Eine offene Rechnung bezahlen, ${fall}: 402 ${code} mit der Zahlung im Fehler, die Rechnung bleibt offen und das Abo überfällig`, async () => {
    const name = code;
    await legeUeberfaelligenAn(name, ausgang(name, zahlung));

    const { status, body } = await bezahle(name, felder);

    assert.deepEqual({ status, type: body.error.type, code: body.error.code }, { status: 402, type: "card_error", code });
    const { rechnung, zahlungen } = await rechnungMitZahlung(name);
    assert.deepEqual(rechnung, OFFEN);
    assert.equal(zahlungen[0].status, beiStripe);
    assert.deepEqual(body.error.payment_intent, zahlungen[0]);
    assert.equal(await aboStatus(name), "past_due");
  });
}

const RUECKKEHR = "https://kunde.test/app";
const bestaetige = (id, felder) => frage(`/v1/payment_intents/${id}/confirm`, { return_url: RUECKKEHR, ...felder });

async function unbestaetigteZahlung(name, zahlung) {
  await legeUeberfaelligenAn(name, ausgang(name, zahlung));
  const { status, body } = await bezahle(name);
  const { rechnung, zahlungen } = await rechnungMitZahlung(name);
  return { antwort: { status, type: body.error.type, code: body.error.code }, rechnung, zahlung: zahlungen[0] };
}

test("Eine offene Rechnung mit Klarna bezahlen: 400, weil die Rückkehradresse fehlt, und die Zahlung wartet mit dem Zahlungsmittel auf ihre Bestätigung", async () => {
  const { antwort, rechnung, zahlung } = await unbestaetigteZahlung("klarna_ohne_adresse", "klarna");

  assert.deepEqual(antwort, { status: 400, type: "invalid_request_error", code: "payment_intent_redirect_confirmation_without_return_url" });
  assert.deepEqual(rechnung, OFFEN);
  assert.deepEqual({ status: zahlung.status, mit: zahlung.payment_method }, { status: "requires_confirmation", mit: kennungenVon("klarna_ohne_adresse").neueKarte });
});

test("Eine Zahlung mit Klarna bestätigen und die Rückkehradresse nennen: die Rechnung ist bezahlt, und das Abo ist wieder aktiv", async () => {
  const { zahlung } = await unbestaetigteZahlung("klarna_bestaetigt", "klarna");

  const { status, body } = await bestaetige(zahlung.id);

  assert.deepEqual({ antwort: status, id: body.id, status: body.status }, { antwort: 200, id: zahlung.id, status: "succeeded" });
  assert.deepEqual((await rechnungMitZahlung("klarna_bestaetigt")).rechnung, BEZAHLT);
  assert.equal(await aboStatus("klarna_bestaetigt"), "active");
});

test("Klarna verlangt beim Bestätigen eine Freigabe: die Zahlung nennt die Weiterleitung und die Rückkehradresse, die Rechnung bleibt offen", async () => {
  const { zahlung } = await unbestaetigteZahlung("klarna_freigabe", "klarna_freigabe");

  const { status, body } = await bestaetige(zahlung.id);

  assert.deepEqual({ antwort: status, status: body.status, art: body.next_action.type, zurueck: body.next_action.redirect_to_url.return_url }, { antwort: 200, status: "requires_action", art: "redirect_to_url", zurueck: RUECKKEHR });
  assert.deepEqual((await rechnungMitZahlung("klarna_freigabe")).rechnung, OFFEN);
});

test("Klarna lehnt beim Bestätigen ab: 402 mit der Zahlung im Fehler, die Rechnung bleibt offen", async () => {
  const { zahlung } = await unbestaetigteZahlung("klarna_abgelehnt", "klarna_abgelehnt");

  const { status, body } = await bestaetige(zahlung.id);

  assert.deepEqual({ antwort: status, status: body.error.payment_intent.status }, { antwort: 402, status: "requires_payment_method" });
  assert.deepEqual((await rechnungMitZahlung("klarna_abgelehnt")).rechnung, OFFEN);
});

for (const { fall, name, felder } of [
  { fall: "die Rückkehradresse fehlt", name: "ohne_rueckkehr", felder: { return_url: "" } },
  { fall: "das Zahlungsmittel nicht dem Kunden gehört", name: "bestaetigen_fremd", felder: { payment_method: "pm_gibt_es_nicht" } },
  { fall: "der Ersatz das Feld nicht kennt", name: "bestaetigen_feld", felder: { off_session: "true" } },
]) {
  test(`Eine Zahlung bestätigen: 400, und sie wartet weiter, wenn ${fall}`, async () => {
    const { zahlung } = await unbestaetigteZahlung(name, "klarna");

    assert.equal((await bestaetige(zahlung.id, felder)).status, 400);
    assert.equal((await rechnungMitZahlung(name)).zahlungen[0].status, "requires_confirmation");
  });
}

test("Eine Zahlung ein zweites Mal bestätigen: 400, und es bleibt bei der ersten Abbuchung", async () => {
  const { zahlung } = await unbestaetigteZahlung("zweimal_bestaetigt", "klarna");
  await bestaetige(zahlung.id);

  assert.equal((await bestaetige(zahlung.id)).status, 400);
  assert.deepEqual((await rechnungMitZahlung("zweimal_bestaetigt")).rechnung, BEZAHLT);
});

test("Eine Zahlung bestätigen, die es bei Stripe nicht gibt: 404", async () => {
  assert.equal((await bestaetige("pi_gibt_es_nicht")).status, 404);
});

test("Sagt der Auftrag nicht, ob der Kunde da ist, gilt er wie bei Stripe als nicht da: die Bank lässt ihn nicht freigeben", async () => {
  await legeUeberfaelligenAn("ohne_angabe", ausgang("ohne_angabe", "freigabe"));
  const { body } = await frage(`${rechnungPfad("ohne_angabe")}/pay`, { payment_method: kennungenVon("ohne_angabe").neueKarte });
  assert.equal(body.error.code, "authentication_required");
});

test("Nach einer abgelehnten Karte ein neuer Versuch, die Karte ist jetzt gedeckt: es ist dieselbe Zahlung, und sie gelingt", async () => {
  await legeUeberfaelligenAn("zweiter_versuch", ausgang("zweiter_versuch", "abgelehnt"));
  await bezahle("zweiter_versuch");
  const { zahlungen: [erste] } = await rechnungMitZahlung("zweiter_versuch");
  await nachbau.legeStripeBestandAn(ausgang("zweiter_versuch", "gelingt"));

  assert.equal((await bezahle("zweiter_versuch")).status, 200);

  const { rechnung, zahlungen } = await rechnungMitZahlung("zweiter_versuch");
  assert.deepEqual(rechnung, BEZAHLT);
  assert.deepEqual(zahlungen.map(({ id, status }) => ({ id, status })), [{ id: erste.id, status: "succeeded" }]);
});

for (const { fall, zahlung } of [
  { fall: "Der Kunde gibt die Zahlung bei seiner Bank frei", zahlung: "freigabe" },
  { fall: "Eine laufende Lastschrift geht ein", zahlung: "laeuft" },
]) {
  test(`${fall}: die Rechnung ist bezahlt, und das Abo ist wieder aktiv`, async () => {
    const name = `abschluss_${zahlung}`;
    await legeUeberfaelligenAn(name, ausgang(name, zahlung));
    await bezahle(name);
    const { rechnung: vorher, zahlungen } = await rechnungMitZahlung(name);
    assert.deepEqual(vorher, OFFEN);

    await nachbau.schliesseZahlungAb(zahlungen[0].client_secret);

    assert.deepEqual((await rechnungMitZahlung(name)).rechnung, BEZAHLT);
    assert.equal(await aboStatus(name), "active");
  });
}

test("Solange die Zahlung läuft, lässt sich die Rechnung nicht noch einmal bezahlen: 400, und es bleibt bei der laufenden", async () => {
  await legeUeberfaelligenAn("laeuft", ausgang("laeuft", "laeuft"));
  assert.equal((await bezahle("laeuft")).status, 200);
  const vorher = await rechnungMitZahlung("laeuft");
  assert.deepEqual(vorher.zahlungen.map(({ status }) => status), ["processing"]);

  assert.equal((await bezahle("laeuft")).status, 400);
  assert.deepEqual(await rechnungMitZahlung("laeuft"), vorher);
});

for (const { fall, name, bestand, felder } of [
  { fall: "sie schon bezahlt ist", name: "schon_bezahlt", bestand: { rechnungen: [offeneRechnungVon("schon_bezahlt", { status: "paid", amount_remaining: 0 })] } },
  { fall: "sie storniert ist", name: "storniert", bestand: { rechnungen: [offeneRechnungVon("storniert", { status: "void" })] } },
  { fall: "das Zahlungsmittel fehlt", name: "ohne_mittel", felder: { payment_method: "" } },
  { fall: "es das Zahlungsmittel nicht gibt", name: "mittel_unbekannt", felder: { payment_method: "pm_gibt_es_nicht" } },
  { fall: "das Zahlungsmittel nicht dem Kunden gehört", name: "mittel_fremd", felder: { payment_method: "pm_neu_nicht_eingerichtet" } },
  { fall: "der Ersatz das Feld nicht kennt", name: "fremdes_feld", felder: { forgive: "true" } },
]) {
  test(`Eine Rechnung bezahlen: 400 ohne Zahlung, wenn ${fall}`, async () => {
    await nachbau.legeStripeBestandAn(mitNeuerKarte("nicht_eingerichtet", starterBestand("nicht_eingerichtet")));
    await legeUeberfaelligenAn(name, bestand);
    const vorher = await rechnungMitZahlung(name);

    assert.equal((await bezahle(name, felder)).status, 400);
    assert.deepEqual(await rechnungMitZahlung(name), vorher);
  });
}

test("Eine Rechnung bezahlen, die es bei Stripe nicht gibt: 404", async () => {
  assert.equal((await bezahle("gibt_es_nicht")).status, 404);
});

test("Ein unbekannter Zahlungsausgang im Anfangsbestand: 400, und nichts ist angelegt", async () => {
  const bestand = ueberfaelligerBestand("ausgang_unbekannt", ausgang("ausgang_unbekannt", "vielleicht"));
  assert.equal((await sendeStripeBestand(nachbau, bestand)).status, 400);
  assert.equal((await frage(rechnungPfad("ausgang_unbekannt"))).status, 404);
});
