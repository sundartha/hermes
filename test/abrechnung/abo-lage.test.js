import assert from "node:assert/strict";
import { test } from "node:test";

import { abbuchungsplan, aboBeendetAus, aboStandAus, laufenderStandAus, unbezahlteWechselrechnung } from "../../src/billing/abo-lage.ts";
import { TARIFE, UNBEKANNTER_PREIS, VISA, VORPERIODE, abo, kunde, laufendVon, phase, posten, zeitplan } from "../gemeinsam/laufendes-abo.js";
import { FOLGEPERIODE, PERIODE, PRO, STARTER } from "../gemeinsam/stripe-bestand.js";

const UEBERNAECHSTE_PERIODE = Object.freeze({ beginn: FOLGEPERIODE.ende, ende: 1898812800 });
const JETZT = PERIODE.beginn + 86_400;
const UNKLAR = Object.freeze({ ok: false, fehler: "subscription_unclear" });

const MASTERCARD = Object.freeze({ id: "pm_mastercard", type: "card", card: { last4: "5555" } });
const LASTSCHRIFT = Object.freeze({ id: "pm_sepa", type: "sepa_debit", sepa_debit: { last4: "3000" } });
const PAYPAL = Object.freeze({ id: "pm_paypal", type: "paypal", paypal: { payer_email: "kunde@paypal.invalid" } });
const LINK = Object.freeze({ id: "pm_link", type: "link", link: {} });

const rechnung = (felder = {}) => ({
  id: "in_1",
  created: PERIODE.beginn,
  total: 594,
  amount_remaining: 594,
  currency: "eur",
  status: "open",
  invoice_pdf: "https://pay.stripe.test/in_1/pdf",
  parent: { subscription_details: { subscription: "sub_1" } },
  ...felder,
});

const angezeigt = (felder, { wechsel = null, vorschau = null, rechnungen = [] } = {}) => aboStandAus({ laufend: laufendVon(felder), wechsel, vorschau, rechnungen });

const beendet = (felder) => abo({ id: "sub_beendet", status: "canceled", ended_at: PERIODE.beginn, ...felder });
const nieBezahlt = (felder) => abo({ id: "sub_nie_bezahlt", status: "incomplete", ...felder });

for (const { fall, abos } of [
  { fall: "Stripe kennt kein Abo", abos: [] },
  { fall: "die erste Zahlung wurde nie abgeschlossen", abos: [nieBezahlt()] },
  { fall: "das Abo ist beendet", abos: [beendet()] },
  { fall: "zwei frühere Abos sind beendet", abos: [beendet(), beendet({ id: "sub_frueher" })] },
]) {
  test(`Kein laufendes Abo: ${fall}`, () => {
    assert.deepEqual(laufenderStandAus(abos, TARIFE), { ok: true, wert: null });
  });
}

for (const { fall, abos, erwartet } of [
  {
    fall: "Ein aktives Abo neben einem beendeten und einem nie bezahlten: es gilt das aktive",
    abos: [nieBezahlt({ preis: PRO }), abo(), beendet({ preis: PRO })],
    erwartet: { aboKennung: "sub_1", planSlug: "starter", ergebnis: "aktiv" },
  },
  {
    fall: "Ein Abo mit überfälliger Zahlung läuft weiter und zeigt die offene Zahlung",
    abos: [abo({ status: "past_due" })],
    erwartet: { aboKennung: "sub_1", planSlug: "starter", ergebnis: "zahlung_offen" },
  },
]) {
  test(fall, () => {
    const { aboKennung, planSlug, ergebnis } = laufenderStandAus(abos, TARIFE).wert;
    assert.deepEqual({ aboKennung, planSlug, ergebnis }, erwartet);
  });
}

for (const { fall, abos } of [
  { fall: "zwei Abos laufen", abos: [abo(), abo({ id: "sub_zweites", preis: PRO })] },
  { fall: "der Preis zu keinem Tarif gehört", abos: [abo({ preis: UNBEKANNTER_PREIS })] },
  { fall: "Stripe keinen Status nennt", abos: [abo({ status: undefined })] },
]) {
  test(`Das Abo ist unklar statt geraten, wenn ${fall}`, () => {
    assert.deepEqual(laufenderStandAus(abos, TARIFE), UNKLAR);
  });
}

const ersteZahlungVerfallen = () => abo({ id: "sub_verfallen", status: "incomplete_expired", ended_at: PERIODE.beginn });

for (const { fall, abos, erwartet } of [
  { fall: "nie eines gebucht: nein", abos: [], erwartet: false },
  { fall: "die erste Zahlung ist noch offen: nein", abos: [nieBezahlt()], erwartet: false },
  { fall: "die erste Zahlung ist verfallen, es gab also nie ein Abo: nein", abos: [ersteZahlungVerfallen()], erwartet: false },
  { fall: "das einzige Abo ist beendet: ja", abos: [beendet()], erwartet: true },
  { fall: "beendet, und ein neuer Kauf wartet noch auf die erste Zahlung: ja", abos: [nieBezahlt(), beendet()], erwartet: true },
  { fall: "beendet, und die erste Zahlung eines neuen Kaufs ist verfallen: ja", abos: [ersteZahlungVerfallen(), beendet()], erwartet: true },
  { fall: "nach einem beendeten läuft wieder eines: nein", abos: [abo(), beendet()], erwartet: false },
  { fall: "nach einem beendeten läuft wieder eines mit überfälliger Zahlung: nein", abos: [abo({ status: "past_due" }), beendet()], erwartet: false },
]) {
  test(`Ist das Abo des Kunden beendet? ${fall[0].toUpperCase()}${fall.slice(1)}`, () => {
    assert.equal(aboBeendetAus(abos), erwartet);
  });
}

const STARTER_AB_FOLGEMONAT = Object.freeze({ planSlug: "starter", at: FOLGEPERIODE.beginn });

for (const { fall, preis, phasen, wechsel } of [
  { fall: "Pro, ab dem nächsten Monat Starter: der Wechsel ist vorgemerkt", preis: PRO, phasen: [phase(PRO, PERIODE), phase(STARTER, FOLGEPERIODE)], wechsel: STARTER_AB_FOLGEMONAT },
  {
    fall: "Pro, erst ab dem übernächsten Monat Starter: der Wechsel ist für dann vorgemerkt",
    preis: PRO,
    phasen: [phase(PRO, PERIODE), phase(PRO, FOLGEPERIODE), phase(STARTER, UEBERNAECHSTE_PERIODE)],
    wechsel: { planSlug: "starter", at: UEBERNAECHSTE_PERIODE.beginn },
  },
  { fall: "der Wechsel zu Starter ist schon vollzogen: keiner mehr vorgemerkt", preis: STARTER, phasen: [phase(PRO, VORPERIODE), phase(STARTER, PERIODE)], wechsel: null },
  { fall: "auch der nächste Monat ist Pro: kein Wechsel vorgemerkt", preis: PRO, phasen: [phase(PRO, PERIODE), phase(PRO, FOLGEPERIODE)], wechsel: null },
]) {
  test(`Zeitplan am Abo, ${fall}; den nächsten Betrag nennt der Zeitplan`, () => {
    const laufend = laufendVon({ preis, schedule: zeitplan(...phasen) });
    assert.deepEqual(abbuchungsplan({ laufend, tarife: TARIFE, jetzt: JETZT }), { ok: true, wert: { wechsel, quelle: { schedule: "sub_sched_1" } } });
  });
}

for (const { fall, jetzt, wechsel } of [
  { fall: "eine Sekunde vor dem Wechsel ist er noch vorgemerkt", jetzt: FOLGEPERIODE.beginn - 1, wechsel: STARTER_AB_FOLGEMONAT },
  { fall: "genau zum Zeitpunkt des Wechsels nicht mehr", jetzt: FOLGEPERIODE.beginn, wechsel: null },
]) {
  test(`Vorgemerkter Wechsel, ${fall}`, () => {
    const laufend = laufendVon({ preis: PRO, schedule: zeitplan(phase(PRO, PERIODE), phase(STARTER, FOLGEPERIODE)) });
    assert.deepEqual(abbuchungsplan({ laufend, tarife: TARIFE, jetzt }).wert.wechsel, wechsel);
  });
}

test("Vorgemerkter Wechsel zu einem Preis, der zu keinem Tarif gehört: das Abo ist unklar statt geraten", () => {
  const laufend = laufendVon({ schedule: zeitplan(phase(STARTER, PERIODE), phase(UNBEKANNTER_PREIS, FOLGEPERIODE)) });
  assert.deepEqual(abbuchungsplan({ laufend, tarife: TARIFE, jetzt: JETZT }), UNKLAR);
});

const endetOhneMittel = (missing_payment_method) => ({ trial_settings: { end_behavior: { missing_payment_method } } });
const TESTPHASE_OHNE_MITTEL = Object.freeze({ status: "trialing", default_payment_method: null });

for (const { fall, felder, quelle } of [
  { fall: "Aktives Abo ohne Zeitplan: den nächsten Betrag nennt das Abo", felder: {}, quelle: { subscription: "sub_1" } },
  { fall: "Enddatum eine Sekunde nach Periodenende: es wird noch einmal abgebucht", felder: { cancel_at: PERIODE.ende + 1 }, quelle: { subscription: "sub_1" } },
  { fall: "Enddatum am Periodenende: keine weitere Abbuchung", felder: { cancel_at: PERIODE.ende }, quelle: null },
  { fall: "Kündigung zum Periodenende: keine weitere Abbuchung", felder: { cancel_at_period_end: true, cancel_at: PERIODE.ende }, quelle: null },
  { fall: "Kündigung zum Periodenende ohne eigenes Datum: keine weitere Abbuchung", felder: { cancel_at_period_end: true }, quelle: null },
  { fall: "Zahlung offen: keine Vorschau, den Betrag zeigt die offene Rechnung", felder: { status: "past_due" }, quelle: null },
  { fall: "Stripe nennt kein Periodenende: keine Vorschau ohne Datum", felder: { items: posten(STARTER, null) }, quelle: null },
  { fall: "Testphase ohne Zahlungsmittel, danach pausiert das Abo: keine nächste Abbuchung", felder: { ...TESTPHASE_OHNE_MITTEL, ...endetOhneMittel("pause") }, quelle: null },
  { fall: "Testphase ohne Zahlungsmittel, danach endet das Abo: keine nächste Abbuchung", felder: { ...TESTPHASE_OHNE_MITTEL, ...endetOhneMittel("cancel") }, quelle: null },
  { fall: "Testphase ohne Zahlungsmittel, danach kommt trotzdem eine Rechnung: den Betrag nennt das Abo", felder: { ...TESTPHASE_OHNE_MITTEL, ...endetOhneMittel("create_invoice") }, quelle: { subscription: "sub_1" } },
  { fall: "Testphase ohne Zahlungsmittel, Stripe schickt keine Angabe zu ihrem Ende: den Betrag nennt das Abo", felder: TESTPHASE_OHNE_MITTEL, quelle: { subscription: "sub_1" } },
  { fall: "Testphase ohne Zahlungsmittel, die Angabe zu ihrem Ende ist leer: den Betrag nennt das Abo", felder: { ...TESTPHASE_OHNE_MITTEL, trial_settings: null }, quelle: { subscription: "sub_1" } },
  { fall: "Testphase mit Karte am Abo: den Betrag nennt das Abo", felder: { status: "trialing", default_payment_method: VISA, ...endetOhneMittel("pause") }, quelle: { subscription: "sub_1" } },
  { fall: "Testphase mit Karte nur beim Kunden: den Betrag nennt das Abo", felder: { ...TESTPHASE_OHNE_MITTEL, customer: kunde(VISA), ...endetOhneMittel("pause") }, quelle: { subscription: "sub_1" } },
  { fall: "Testphase vorbei, das Abo läuft ohne Zahlungsmittel: den Betrag nennt das Abo", felder: { status: "active", default_payment_method: null, ...endetOhneMittel("pause") }, quelle: { subscription: "sub_1" } },
]) {
  test(fall, () => {
    assert.deepEqual(abbuchungsplan({ laufend: laufendVon(felder), tarife: TARIFE, jetzt: JETZT }), { ok: true, wert: { wechsel: null, quelle } });
  });
}

const STARTER_STAND = Object.freeze({
  planSlug: "starter",
  zustand: "aktiv",
  priceCents: 499,
  currency: "eur",
  currentPeriodEnd: PERIODE.ende,
  cancelAt: null,
  scheduledChange: null,
  nextCharge: null,
});
const NAECHSTE_594 = Object.freeze({ amountCents: 594, currency: "eur", at: PERIODE.ende });
const VORSCHAU_594 = Object.freeze({ amount_due: 594, currency: "eur" });

for (const { fall, felder, lage, erwartet } of [
  { fall: "Starter läuft weiter: der Kunde sieht Preis und nächste Abbuchung", felder: {}, lage: { vorschau: VORSCHAU_594 }, erwartet: { ...STARTER_STAND, nextCharge: NAECHSTE_594 } },
  {
    fall: "Pro mit vorgemerktem Starter: Pro gilt weiter, der Kunde sieht Wechsel und Starter-Betrag",
    felder: { preis: PRO },
    lage: { wechsel: STARTER_AB_FOLGEMONAT, vorschau: VORSCHAU_594 },
    erwartet: { ...STARTER_STAND, planSlug: "business", priceCents: 999, scheduledChange: STARTER_AB_FOLGEMONAT, nextCharge: NAECHSTE_594 },
  },
  { fall: "Kündigung zum Periodenende: das Abo läuft bis dahin", felder: { cancel_at_period_end: true, cancel_at: PERIODE.ende }, erwartet: { ...STARTER_STAND, cancelAt: PERIODE.ende } },
  { fall: "Kündigung zum Periodenende ohne eigenes Datum: das Ende ist das Periodenende", felder: { cancel_at_period_end: true }, erwartet: { ...STARTER_STAND, cancelAt: PERIODE.ende } },
  { fall: "Festes Enddatum am Periodenende: das Abo läuft bis dahin", felder: { cancel_at: PERIODE.ende }, erwartet: { ...STARTER_STAND, cancelAt: PERIODE.ende } },
  {
    fall: "Festes Enddatum erst nach dem Folgemonat: der Kunde sieht Ende und nächste Abbuchung",
    felder: { cancel_at: FOLGEPERIODE.ende },
    lage: { vorschau: VORSCHAU_594 },
    erwartet: { ...STARTER_STAND, cancelAt: FOLGEPERIODE.ende, nextCharge: NAECHSTE_594 },
  },
  { fall: "Zahlung offen: der Kunde sieht sie, ohne nächste Abbuchung", felder: { status: "past_due" }, erwartet: { ...STARTER_STAND, zustand: "zahlung_offen" } },
]) {
  test(`Angezeigtes Abo, ${fall}`, () => {
    assert.deepEqual(angezeigt(felder, lage).subscription, erwartet);
  });
}

test("Ohne laufendes Abo sieht der Kunde kein Abo und kein Zahlungsmittel, seine alten Rechnungen aber weiter", () => {
  const stand = aboStandAus({ laufend: null, wechsel: null, vorschau: null, rechnungen: [rechnung({ status: "paid", amount_remaining: 0 })] });
  assert.deepEqual(stand, {
    subscription: null,
    paymentMethod: null,
    invoices: [{ createdAt: PERIODE.beginn, amountCents: 594, currency: "eur", status: "paid", pdfUrl: "https://pay.stripe.test/in_1/pdf", dueCents: null }],
  });
});

test("Rechnungen: Entwürfe und stornierte fehlen, offene, bezahlte und uneinbringliche stehen in der Liste", () => {
  const rechnungen = ["draft", "open", "paid", "uncollectible", "void"].map((status) => rechnung({ id: `in_${status}`, status }));
  assert.deepEqual(angezeigt({}, { rechnungen }).invoices.map(({ status }) => status), ["open", "paid", "uncollectible"]);
});

test("Eine Rechnung ohne PDF steht in der Liste, ohne Link", () => {
  assert.deepEqual(angezeigt({}, { rechnungen: [rechnung({ invoice_pdf: null })] }).invoices.map(({ status, pdfUrl }) => ({ status, pdfUrl })), [{ status: "open", pdfUrl: null }]);
});

const UEBERFAELLIG = Object.freeze({ status: "past_due" });
const WECHSEL_UNBEZAHLT = Object.freeze({ status: "past_due", latest_invoice: "in_wechsel", pending_update: { expires_at: FOLGEPERIODE.beginn } });

for (const { fall, felder = UEBERFAELLIG, angaben, dueCents } of [
  { fall: "die offene Monatsrechnung: der ganze Betrag", angaben: {}, dueCents: 594 },
  { fall: "eine schon teilweise bezahlte Rechnung: nur der Rest", angaben: { amount_remaining: 394 }, dueCents: 394 },
  { fall: "die Monatsrechnung neben einem unbezahlten Wechsel zu Pro: der ganze Betrag", felder: WECHSEL_UNBEZAHLT, angaben: {}, dueCents: 594 },
  { fall: "die Rechnung des unbezahlten Wechsels zu Pro, die ein neues Zahlungsmittel storniert: nichts", felder: WECHSEL_UNBEZAHLT, angaben: { id: "in_wechsel" }, dueCents: null },
  { fall: "eine Rechnung aus einem früheren Abo: nichts", angaben: { parent: { subscription_details: { subscription: "sub_frueher" } } }, dueCents: null },
  { fall: "eine Rechnung ohne Abo: nichts", angaben: { parent: null }, dueCents: null },
  { fall: "eine uneinbringliche Rechnung: nichts", angaben: { status: "uncollectible" }, dueCents: null },
  { fall: "eine offene Rechnung bei aktivem Abo, die Lastschrift ist noch unterwegs: nichts", felder: {}, angaben: {}, dueCents: null },
]) {
  test(`Was ein neues Zahlungsmittel sofort bezahlt, ${fall}`, () => {
    const { invoices } = angezeigt(felder, { rechnungen: [rechnung(angaben)] });
    assert.deepEqual(invoices.map((gezeigt) => gezeigt.dueCents), [dueCents]);
  });
}

for (const { fall, amAbo, amKunden = null, erwartet } of [
  { fall: "die Karte am Abo geht vor der am Kunden", amAbo: VISA, amKunden: MASTERCARD, erwartet: { id: "pm_visa", type: "card", last4: "4242" } },
  { fall: "ohne Karte am Abo gilt die am Kunden", amAbo: null, amKunden: MASTERCARD, erwartet: { id: "pm_mastercard", type: "card", last4: "5555" } },
  { fall: "eine Lastschrift zeigt vier Stellen", amAbo: LASTSCHRIFT, erwartet: { id: "pm_sepa", type: "sepa_debit", last4: "3000" } },
  { fall: "PayPal hat keine vier Stellen", amAbo: PAYPAL, erwartet: { id: "pm_paypal", type: "paypal", last4: null } },
  { fall: "Link hat keine vier Stellen", amAbo: LINK, erwartet: { id: "pm_link", type: "link", last4: null } },
  { fall: "keines hinterlegt", amAbo: null, erwartet: null },
]) {
  test(`Angezeigtes Zahlungsmittel: ${fall}`, () => {
    assert.deepEqual(angezeigt({ default_payment_method: amAbo, customer: kunde(amKunden) }).paymentMethod, erwartet);
  });
}

for (const { fall, lies } of [
  { fall: "das Zahlungsmittel keine Art nennt", lies: () => laufendVon({ default_payment_method: { id: "pm_ohne_art" } }) },
  { fall: "die Liste der Rechnungen fehlt", lies: () => aboStandAus({ laufend: laufendVon(), wechsel: null, vorschau: null, rechnungen: undefined }) },
  { fall: "die Vorschau keinen Betrag nennt", lies: () => angezeigt({}, { vorschau: { currency: "eur" } }) },
]) {
  test(`Kein lückenhafter Stand, sondern ein Fehler, wenn ${fall}`, () => {
    assert.throws(lies);
  });
}

for (const { fall, felder, erwartet } of [
  { fall: "ein Wechsel zu Pro wartet auf seine Zahlung: dessen Rechnung", felder: { pending_update: { expires_at: FOLGEPERIODE.beginn }, latest_invoice: "in_wechsel" }, erwartet: "in_wechsel" },
  { fall: "nur die Monatsrechnung ist offen: keine, der genutzte Monat wird nicht erlassen", felder: { status: "past_due", latest_invoice: "in_monat" }, erwartet: null },
  { fall: "ein Wechsel wartet, aber Stripe nennt keine Rechnung: keine", felder: { pending_update: { expires_at: FOLGEPERIODE.beginn } }, erwartet: null },
]) {
  test(`Welche Rechnung eine Kündigung storniert, ${fall}`, () => {
    assert.equal(unbezahlteWechselrechnung(laufendVon(felder)), erwartet);
  });
}
