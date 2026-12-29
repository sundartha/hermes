import assert from "node:assert/strict";
import { test } from "node:test";

import {
  betragAngekuendigt,
  eingerichtetesMittel,
  felderZumZuruecknehmen,
  herabstufungsZeitplan,
  hindernisFuerHerabstufung,
  istVorgemerkt,
  mussGekuendigtWerden,
  schrittImLaufendenTarif,
  vertragsdatum,
  vorgemerkteHerabstufung,
  vormerkungZuLoesen,
  vorschauGilt,
  wechselbetragAus,
  wechselvorschauWeg,
  zeitplanZuErneuern,
} from "../../src/billing/abo-entscheidung.ts";
import { UNBEKANNTER_PREIS, VORPERIODE, laufendVon, phase, posten, zeitplan } from "../gemeinsam/laufendes-abo.js";
import { FOLGEPERIODE, PERIODE, PLUS, PRO, STARTER } from "../gemeinsam/stripe-bestand.js";

const JETZT = PERIODE.beginn + 86_400;
const CONFIG = Object.freeze({ billing: { stripeStarterPriceId: STARTER.id, stripePlusPriceId: PLUS.id, stripeBusinessPriceId: PRO.id } });
const ZUM_PERIODENENDE = Object.freeze({ cancel_at_period_end: true, cancel_at: PERIODE.ende });
const NICHT_MOEGLICH = Object.freeze({ ok: false, fehler: "upgrade_not_possible" });
const UNKLAR = Object.freeze({ ok: false, fehler: "subscription_unclear" });

const zweiPosten = { data: [...posten(STARTER).data, { ...posten(PRO).data[0], id: "si_zusatz" }] };
const wegFuer = (felder, { ziel = "business", config = CONFIG } = {}) => wechselvorschauWeg({ laufend: laufendVon(felder), plan: ziel, config, jetzt: JETZT });

for (const { fall, felder } of [
  { fall: "ohne Vormerkung", felder: {} },
  { fall: "mit Kündigung zum Periodenende", felder: ZUM_PERIODENENDE },
  { fall: "mit Kündigung zu einem festen Datum", felder: { cancel_at: FOLGEPERIODE.ende } },
  { fall: "im ersten Monat nach dem Wechsel von Pro, der Zeitplan hängt noch am Abo", felder: { schedule: zeitplan(phase(PRO, VORPERIODE), phase(STARTER, PERIODE)) } },
  { fall: "mit einem früheren, noch unbezahlten Wechsel zu Pro", felder: { pending_update: { expires_at: FOLGEPERIODE.beginn }, latest_invoice: "in_wechsel" } },
]) {
  test(`Vorschau auf Pro, Starter ${fall}: den Betrag für die Umstellung des laufenden Postens auf den Pro-Preis nennt Stripe`, () => {
    assert.deepEqual(wegFuer(felder), { ok: true, wert: { erfragen: { abo: "sub_1", posten: "si_1", preis: PRO.id } } });
  });
}

for (const { fall, felder } of [
  { fall: "vorgemerktem Wechsel zu Starter", felder: { schedule: zeitplan(phase(PRO, PERIODE), phase(STARTER, FOLGEPERIODE)) } },
  { fall: "Kündigung zum Periodenende", felder: ZUM_PERIODENENDE },
  { fall: "Kündigung zu einem festen Datum", felder: { cancel_at: FOLGEPERIODE.ende } },
]) {
  test(`Vorschau auf Pro, Pro mit ${fall}: 0 Cent, denn Pro ist schon bezahlt`, () => {
    assert.deepEqual(wegFuer({ preis: PRO, ...felder }), { ok: true, wert: { vorschau: { amountCents: 0, creditCents: 0, currency: "eur", prorationDate: JETZT } } });
  });
}

for (const { fall, felder, config, erwartet } of [
  { fall: "Pro ohne Vormerkung: es gibt nichts zu wechseln", felder: { preis: PRO }, erwartet: NICHT_MOEGLICH },
  { fall: "Pro, dessen Zeitplan bei Pro bleibt: es gibt nichts zu wechseln", felder: { preis: PRO, schedule: zeitplan(phase(PRO, PERIODE), phase(PRO, FOLGEPERIODE)) }, erwartet: NICHT_MOEGLICH },
  { fall: "Starter mit überfälliger Zahlung: erst bezahlen", felder: { status: "past_due" }, erwartet: NICHT_MOEGLICH },
  { fall: "Starter mit unbezahlter Rechnung: erst bezahlen", felder: { status: "unpaid" }, erwartet: NICHT_MOEGLICH },
  { fall: "gekündigtes Pro mit überfälliger Zahlung: erst bezahlen", felder: { preis: PRO, status: "past_due", ...ZUM_PERIODENENDE }, erwartet: NICHT_MOEGLICH },
  { fall: "Starter mit zwei Posten: welcher wechselt, ist offen", felder: { items: zweiPosten }, erwartet: NICHT_MOEGLICH },
  { fall: "gekündigter Starter mit zwei Posten: nicht 0 Cent", felder: { items: zweiPosten, ...ZUM_PERIODENENDE }, erwartet: NICHT_MOEGLICH },
  { fall: "Starter, während kein Pro-Preis eingestellt ist", felder: {}, config: { billing: { ...CONFIG.billing, stripeBusinessPriceId: "" } }, erwartet: NICHT_MOEGLICH },
  {
    fall: "Pro, dessen Zeitplan zu einem unbekannten Preis wechselt: unklar statt geraten",
    felder: { preis: PRO, schedule: zeitplan(phase(PRO, PERIODE), phase(UNBEKANNTER_PREIS, FOLGEPERIODE)) },
    erwartet: UNKLAR,
  },
]) {
  test(`Keine Vorschau auf Pro, ${fall}`, () => {
    assert.deepEqual(wegFuer(felder, { config }), erwartet);
  });
}

const PLUS_DANACH_STARTER = Object.freeze({ schedule: zeitplan(phase(PLUS, PERIODE), phase(STARTER, FOLGEPERIODE)) });
const PRO_DANACH_PLUS = Object.freeze({ schedule: zeitplan(phase(PRO, PERIODE), phase(PLUS, FOLGEPERIODE)) });

for (const { fall, felder, ziel, preis } of [
  { fall: "Starter zu Plus", felder: {}, ziel: "plus", preis: PLUS },
  { fall: "Plus zu Pro", felder: { preis: PLUS }, ziel: "business", preis: PRO },
  { fall: "gekündigtes Plus zu Pro", felder: { preis: PLUS, ...ZUM_PERIODENENDE }, ziel: "business", preis: PRO },
  { fall: "Plus zu Pro im ersten Monat nach dem Wechsel von Pro, der Zeitplan hängt noch am Abo", felder: { preis: PLUS, schedule: zeitplan(phase(PRO, VORPERIODE), phase(PLUS, PERIODE)) }, ziel: "business", preis: PRO },
]) {
  test(`Vorschau auf einen höheren Tarif, ${fall}: Stripe nennt den Betrag für genau diesen Tarif`, () => {
    assert.deepEqual(wegFuer(felder, { ziel }), { ok: true, wert: { erfragen: { abo: "sub_1", posten: "si_1", preis: preis.id } } });
  });
}

for (const { fall, felder, ziel, erwartet } of [
  { fall: "Plus läuft ohne Vormerkung, Ziel Plus: es gibt nichts zu wechseln", felder: { preis: PLUS }, ziel: "plus", erwartet: NICHT_MOEGLICH },
  { fall: "Pro läuft, Ziel Plus: nach unten geht es erst zum Ende des bezahlten Monats", felder: { preis: PRO }, ziel: "plus", erwartet: NICHT_MOEGLICH },
  { fall: "gekündigtes Pro, Ziel Plus: nicht 0 Cent", felder: { preis: PRO, ...ZUM_PERIODENENDE }, ziel: "plus", erwartet: NICHT_MOEGLICH },
  { fall: "Plus mit vorgemerktem Starter, Ziel Pro: erst bei Plus bleiben, sonst ginge die Vormerkung bei einer abgelehnten Karte verloren", felder: { preis: PLUS, ...PLUS_DANACH_STARTER }, ziel: "business", erwartet: NICHT_MOEGLICH },
  { fall: "Plus, dessen Zeitplan zu einem unbekannten Preis wechselt, Ziel Pro: unklar statt geraten", felder: { preis: PLUS, schedule: zeitplan(phase(PLUS, PERIODE), phase(UNBEKANNTER_PREIS, FOLGEPERIODE)) }, ziel: "business", erwartet: UNKLAR },
]) {
  test(`Keine Vorschau auf einen höheren Tarif, ${fall}`, () => {
    assert.deepEqual(wegFuer(felder, { ziel }), erwartet);
  });
}

test("Vorschau auf Plus, Plus mit vorgemerktem Starter: 0 Cent, denn Plus ist schon bezahlt", () => {
  assert.deepEqual(wegFuer({ preis: PLUS, ...PLUS_DANACH_STARTER }, { ziel: "plus" }), { ok: true, wert: { vorschau: { amountCents: 0, creditCents: 0, currency: "eur", prorationDate: JETZT } } });
});

const zeile = (amount, parent) => ({ object: "line_item", amount, currency: "eur", parent });
const abozeile = (amount, proration = false) => zeile(amount, { type: "subscription_item_details", subscription_item_details: { proration } });
const einmalzeile = (amount) => zeile(amount, { type: "invoice_item_details", invoice_item_details: { proration: false }, subscription_item_details: null });

const antwortVonStripe = ({ data = [abozeile(3699), einmalzeile(-1000)], has_more = false } = {}) => ({
  object: "invoice",
  total: 2699,
  amount_due: 2599,
  currency: "eur",
  lines: { object: "list", has_more, data },
});
const MIT_ABZUG = Object.freeze({ abo: "sub_1", prorationDate: JETZT, creditCents: 1000 });

test("Betrag des Wechsels zu Pro: der Kunde sieht den Abzug und was heute abgebucht wird, nicht die Rechnungssumme vor dem Guthaben", () => {
  assert.deepEqual(wechselbetragAus(antwortVonStripe(), MIT_ABZUG), { amountCents: 2599, creditCents: 1000, currency: "eur", prorationDate: JETZT });
});

test("Betrag des Wechsels zu Pro ohne Abzug: die Rechnung hat nur den vollen Monatspreis", () => {
  const antwort = antwortVonStripe({ data: [abozeile(3699)] });
  assert.deepEqual(wechselbetragAus(antwort, { ...MIT_ABZUG, creditCents: 0 }), { amountCents: 2599, creditCents: 0, currency: "eur", prorationDate: JETZT });
});

for (const { fall, antwort, creditCents = 1000 } of [
  { fall: "Stripe nur einen Teil des Monats berechnet, etwa weil das Abo vorher endet", antwort: antwortVonStripe({ data: [abozeile(1200, true), einmalzeile(-1000)] }) },
  { fall: "Stripe zusätzlich selbst nach Tagen verrechnet", antwort: antwortVonStripe({ data: [abozeile(3699), abozeile(-500, true), einmalzeile(-1000)] }) },
  { fall: "ein Posten dabei ist, der nicht zum Wechsel gehört", antwort: antwortVonStripe({ data: [abozeile(3699), einmalzeile(-1000), einmalzeile(500)] }) },
  { fall: "der Abzug fehlt", antwort: antwortVonStripe({ data: [abozeile(3699)] }) },
  { fall: "Stripe einen anderen Betrag abzieht", antwort: antwortVonStripe({ data: [abozeile(3699), einmalzeile(-1001)] }) },
  { fall: "etwas abgezogen wird, obwohl nichts übrig ist", antwort: antwortVonStripe(), creditCents: 0 },
  { fall: "keine Zeile den Betrag erklärt", antwort: antwortVonStripe({ data: [] }), creditCents: 0 },
  { fall: "Stripe mehr Zeilen hat, als es mitschickt", antwort: antwortVonStripe({ has_more: true }) },
]) {
  test(`Betrag des Wechsels zu Pro: ein Fehler statt eines falschen Betrags, wenn ${fall}`, () => {
    assert.throws(() => wechselbetragAus(antwort, { ...MIT_ABZUG, creditCents }), /ohne sicheren Betrag/);
  });
}

for (const { fall, prorationDate, periodenBeginn = PERIODE.beginn, erwartet } of [
  { fall: "gerade erst angezeigt: gilt", prorationDate: JETZT, erwartet: true },
  { fall: "genau 15 Minuten alt: gilt noch", prorationDate: JETZT - 900, erwartet: true },
  { fall: "eine Sekunde älter als 15 Minuten: abgelaufen", prorationDate: JETZT - 901, erwartet: false },
  { fall: "eine Sekunde in der Zukunft: gilt nicht", prorationDate: JETZT + 1, erwartet: false },
  { fall: "in Millisekunden statt Sekunden: gilt nicht", prorationDate: JETZT * 1000, erwartet: false },
  { fall: "genau zu Beginn des laufenden Monats: gilt", prorationDate: JETZT - 300, periodenBeginn: JETZT - 300, erwartet: true },
  { fall: "aus dem vorigen Monat, dessen Betrag nicht mehr stimmt: abgelaufen", prorationDate: JETZT - 301, periodenBeginn: JETZT - 300, erwartet: false },
]) {
  test(`Gilt der angezeigte Betrag für den Wechsel zu Pro noch? ${fall}`, () => {
    assert.equal(vorschauGilt({ prorationDate, periodenBeginn, jetzt: JETZT }), erwartet);
  });
}

const ALTER_ZEITPLAN = Object.freeze({ schedule: zeitplan(phase(PRO, VORPERIODE), phase(STARTER, PERIODE)) });

for (const { fall, felder, erwartet } of [
  { fall: "ein laufendes Abo ohne Ende: ja", felder: {}, erwartet: true },
  { fall: "ein laufendes Abo mit überfälliger Zahlung: ja", felder: { status: "past_due" }, erwartet: true },
  { fall: "ein festes Enddatum nach dem bezahlten Monat, denn bis dahin würde noch abgebucht: ja", felder: { cancel_at: PERIODE.ende + 1 }, erwartet: true },
  { fall: "ein Zeitplan, der die schon erklärte Kündigung überschreiben könnte: ja", felder: { ...ZUM_PERIODENENDE, ...ALTER_ZEITPLAN }, erwartet: true },
  { fall: "ein Abo, das schon zum Ende des bezahlten Monats gekündigt ist: nein", felder: ZUM_PERIODENENDE, erwartet: false },
  { fall: "ein festes Enddatum genau zum Ende des bezahlten Monats: nein", felder: { cancel_at: PERIODE.ende }, erwartet: false },
]) {
  test(`Muss Hermes bei Stripe noch kündigen? ${fall}`, () => {
    assert.equal(mussGekuendigtWerden(laufendVon(felder)), erwartet);
  });
}

for (const { fall, felder, erwartet } of [
  { fall: "zum Ende des bezahlten Monats: das Ende entfällt", felder: ZUM_PERIODENENDE, erwartet: { cancel_at_period_end: "false" } },
  { fall: "zu einem festen Datum: das Datum entfällt, und es wird nichts verrechnet", felder: { cancel_at: FOLGEPERIODE.ende }, erwartet: { cancel_at: "", proration_behavior: "none" } },
]) {
  test(`Kündigung zurücknehmen, ${fall}`, () => {
    assert.deepEqual(felderZumZuruecknehmen(laufendVon(felder)), erwartet);
  });
}

for (const { fall, felder, ziel = "starter", hebtKuendigungAuf = false, erwartet } of [
  { fall: "laufendes Pro: möglich", felder: { preis: PRO }, erwartet: null },
  { fall: "gekündigtes Pro, der Kunde weiß, dass die Kündigung entfällt: möglich", felder: { preis: PRO, ...ZUM_PERIODENENDE }, hebtKuendigungAuf: true, erwartet: null },
  { fall: "gekündigtes Pro, der Kunde weiß nichts davon: erst bestätigen", felder: { preis: PRO, ...ZUM_PERIODENENDE }, erwartet: "cancellation_pending" },
  { fall: "Pro mit Kündigung zu einem festen Datum, der Kunde weiß nichts davon: erst bestätigen", felder: { preis: PRO, cancel_at: FOLGEPERIODE.ende }, erwartet: "cancellation_pending" },
  { fall: "Starter läuft schon", felder: {}, erwartet: "already_on_plan" },
  { fall: "Starter mit unbezahltem Wechsel zu Pro: den bricht ein eigener Auftrag ab", felder: { pending_update: { expires_at: FOLGEPERIODE.beginn }, latest_invoice: "in_wechsel" }, erwartet: "already_on_plan" },
  { fall: "Pro mit überfälliger Zahlung: erst bezahlen", felder: { preis: PRO, status: "past_due" }, erwartet: "downgrade_not_possible" },
  { fall: "Pro mit unbezahlter Rechnung: erst bezahlen", felder: { preis: PRO, status: "unpaid" }, erwartet: "downgrade_not_possible" },
  { fall: "Pro mit einem zweiten Posten, der sonst verloren ginge", felder: { items: { data: zweiPosten.data.toReversed() } }, erwartet: "downgrade_not_possible" },
  { fall: "laufendes Plus zu Starter: möglich", felder: { preis: PLUS }, erwartet: null },
  { fall: "laufendes Pro zu Plus: möglich", felder: { preis: PRO }, ziel: "plus", erwartet: null },
  { fall: "gekündigtes Pro zu Plus, der Kunde weiß nichts davon: erst bestätigen", felder: { preis: PRO, ...ZUM_PERIODENENDE }, ziel: "plus", erwartet: "cancellation_pending" },
  { fall: "Plus zu Plus: läuft schon", felder: { preis: PLUS }, ziel: "plus", erwartet: "already_on_plan" },
  { fall: "Starter zu Plus: das ist kein Wechsel nach unten", felder: {}, ziel: "plus", erwartet: "downgrade_not_possible" },
]) {
  test(`Wechsel zu einem kleineren Tarif, ${fall}`, () => {
    assert.equal(hindernisFuerHerabstufung(laufendVon(felder), { plan: ziel, liftsCancellation: hebtKuendigungAuf }), erwartet);
  });
}

const UEBERNAECHSTE_PERIODE = Object.freeze({ beginn: FOLGEPERIODE.ende, ende: 1898812800 });
const DANACH_STARTER = Object.freeze({ schedule: zeitplan(phase(PRO, PERIODE), phase(STARTER, FOLGEPERIODE)) });
const DANACH_PRO = Object.freeze({ schedule: zeitplan(phase(PRO, PERIODE), phase(PRO, FOLGEPERIODE)) });
const DANACH_UNBEKANNT = Object.freeze({ schedule: zeitplan(phase(PRO, PERIODE), phase(UNBEKANNTER_PREIS, FOLGEPERIODE)) });
const JA = Object.freeze({ ok: true, wert: true });
const NEIN = Object.freeze({ ok: true, wert: false });
const ZU_SPAET = Object.freeze({ ok: false, fehler: "already_on_plan" });

const ok = (wert) => ({ ok: true, wert });
const VORGEMERKT_STARTER = Object.freeze(ok("starter"));
const NICHTS_VORGEMERKT = Object.freeze(ok(null));

for (const { fall, felder, erwartet } of [
  { fall: "ab dem nächsten Monat Starter: Starter", felder: DANACH_STARTER, erwartet: VORGEMERKT_STARTER },
  { fall: "ohne Zeitplan: nichts", felder: {}, erwartet: NICHTS_VORGEMERKT },
  { fall: "der Zeitplan endet mit Pro: nichts", felder: { schedule: zeitplan(phase(PRO, PERIODE)) }, erwartet: NICHTS_VORGEMERKT },
  { fall: "auch der nächste Monat ist Pro: nichts", felder: DANACH_PRO, erwartet: NICHTS_VORGEMERKT },
  { fall: "Starter beginnt erst im übernächsten Monat: nichts", felder: { schedule: zeitplan(phase(PRO, PERIODE), phase(PRO, FOLGEPERIODE), phase(STARTER, UEBERNAECHSTE_PERIODE)) }, erwartet: NICHTS_VORGEMERKT },
  { fall: "die Kündigung zum Periodenende steht noch: nichts", felder: { ...DANACH_STARTER, ...ZUM_PERIODENENDE }, erwartet: NICHTS_VORGEMERKT },
  { fall: "eine Kündigung zu einem festen Datum steht noch: nichts", felder: { ...DANACH_STARTER, cancel_at: FOLGEPERIODE.ende }, erwartet: NICHTS_VORGEMERKT },
  { fall: "danach kommt ein unbekannter Preis: unklar statt geraten", felder: DANACH_UNBEKANNT, erwartet: UNKLAR },
  { fall: "ab dem nächsten Monat Plus: Plus", felder: PRO_DANACH_PLUS, erwartet: ok("plus") },
  { fall: "Plus läuft, ab dem nächsten Monat Starter: Starter", felder: { preis: PLUS, ...PLUS_DANACH_STARTER }, erwartet: VORGEMERKT_STARTER },
  { fall: "Plus läuft, ab dem nächsten Monat Pro: nichts, denn das ist kein kleinerer Tarif", felder: { preis: PLUS, schedule: zeitplan(phase(PLUS, PERIODE), phase(PRO, FOLGEPERIODE)) }, erwartet: NICHTS_VORGEMERKT },
]) {
  test(`Welcher kleinere Tarif ist zum Ende des bezahlten Monats vorgemerkt? ${fall}`, () => {
    assert.deepEqual(vorgemerkteHerabstufung(laufendVon({ preis: PRO, ...felder }), CONFIG, JETZT), erwartet);
  });
}

for (const { fall, laufend, erwartet } of [
  { fall: "Starter ist vorgemerkt: ja", laufend: laufendVon({ preis: PRO, ...DANACH_STARTER }), erwartet: true },
  { fall: "stattdessen ist Plus vorgemerkt: nein", laufend: laufendVon({ preis: PRO, ...PRO_DANACH_PLUS }), erwartet: false },
  { fall: "nichts ist vorgemerkt: nein", laufend: laufendVon({ preis: PRO }), erwartet: false },
  { fall: "danach kommt ein unbekannter Preis: nein", laufend: laufendVon({ preis: PRO, ...DANACH_UNBEKANNT }), erwartet: false },
  { fall: "bei Stripe läuft kein Abo mehr: nein", laufend: null, erwartet: false },
]) {
  test(`Hat Stripe den Wechsel zu Starter angenommen? ${fall}`, () => {
    assert.equal(istVorgemerkt({ laufend, plan: "starter", config: CONFIG, jetzt: JETZT }), erwartet);
  });
}

for (const { fall, felder, erwartet } of [
  { fall: "Starter ist vorgemerkt: die Vormerkung muss weg", felder: { preis: PRO, ...DANACH_STARTER }, erwartet: JA },
  { fall: "Starter ist vorgemerkt und Pro gekündigt: die Vormerkung muss weg", felder: { preis: PRO, ...DANACH_STARTER, ...ZUM_PERIODENENDE }, erwartet: JA },
  { fall: "nichts ist vorgemerkt: nichts zu tun", felder: { preis: PRO }, erwartet: NEIN },
  { fall: "Pro ist nur gekündigt: nichts zu tun", felder: { preis: PRO, ...ZUM_PERIODENENDE }, erwartet: NEIN },
  { fall: "der Zeitplan bleibt bei Pro: nichts zu tun", felder: { preis: PRO, ...DANACH_PRO }, erwartet: NEIN },
  { fall: "danach kommt ein unbekannter Preis: unklar statt einer Erfolgsmeldung", felder: { preis: PRO, ...DANACH_UNBEKANNT }, erwartet: UNKLAR },
  { fall: "Starter gilt inzwischen: zu spät", felder: {}, erwartet: ZU_SPAET },
  { fall: "Plus gilt inzwischen: zu spät", felder: { preis: PLUS }, erwartet: ZU_SPAET },
  { fall: "Plus ist vorgemerkt: die Vormerkung muss weg", felder: { preis: PRO, ...PRO_DANACH_PLUS }, erwartet: JA },
]) {
  test(`Bei Pro bleiben, ${fall}`, () => {
    assert.deepEqual(vormerkungZuLoesen({ laufend: laufendVon(felder), plan: "business", config: CONFIG, jetzt: JETZT }), erwartet);
  });
}

test("Bei Plus bleiben, Starter ist vorgemerkt: die Vormerkung muss weg", () => {
  assert.deepEqual(vormerkungZuLoesen({ laufend: laufendVon({ preis: PLUS, ...PLUS_DANACH_STARTER }), plan: "plus", config: CONFIG, jetzt: JETZT }), JA);
});

const gemerkt = (zeitpunkt, kuendigung) => ({ metadata: { pro_auftrag: `${zeitpunkt}:${kuendigung}` } });
const schrittFuer = ({ felder, hebtKuendigungAuf }) =>
  schrittImLaufendenTarif({ laufend: laufendVon({ preis: PRO, ...felder }), auftrag: { prorationDate: JETZT, liftsCancellation: hebtKuendigungAuf }, config: CONFIG, jetzt: JETZT });
const schritt = (wert) => ({ ok: true, wert });
const UNGESEHEN = Object.freeze({ ok: false, fehler: "cancellation_pending" });

for (const { fall, felder, hebtKuendigungAuf = false, erwartet } of [
  { fall: "nichts ist vorgemerkt: nichts zu tun", felder: {}, erwartet: schritt("nichts") },
  { fall: "der Zeitplan bleibt bei Pro: nichts zu tun", felder: DANACH_PRO, erwartet: schritt("nichts") },
  { fall: "Starter ist vorgemerkt: aufheben", felder: DANACH_STARTER, erwartet: schritt("aufheben") },
  { fall: "zum Monatsende gekündigt, der Kunde weiß, dass die Kündigung entfällt: aufheben", felder: ZUM_PERIODENENDE, hebtKuendigungAuf: true, erwartet: schritt("aufheben") },
  { fall: "zu einem festen Datum gekündigt, der Kunde weiß, dass die Kündigung entfällt: aufheben", felder: { cancel_at: FOLGEPERIODE.ende }, hebtKuendigungAuf: true, erwartet: schritt("aufheben") },
  { fall: "gekündigt und Starter vorgemerkt, der Kunde weiß, dass die Kündigung entfällt: aufheben", felder: { ...DANACH_STARTER, ...ZUM_PERIODENENDE }, hebtKuendigungAuf: true, erwartet: schritt("aufheben") },
  { fall: "zum Monatsende gekündigt, der Kunde weiß nichts davon: erst bestätigen", felder: ZUM_PERIODENENDE, erwartet: UNGESEHEN },
  { fall: "zu einem festen Datum gekündigt, der Kunde weiß nichts davon: erst bestätigen", felder: { cancel_at: FOLGEPERIODE.ende }, erwartet: UNGESEHEN },
  { fall: "gekündigt und Starter vorgemerkt, der Kunde weiß nichts von der Kündigung: erst bestätigen", felder: { ...DANACH_STARTER, ...ZUM_PERIODENENDE }, erwartet: UNGESEHEN },
  { fall: "gekündigt, ein früherer Auftrag mit anderem Zeitpunkt hob schon einmal eine Kündigung auf: die neue erst bestätigen", felder: { ...ZUM_PERIODENENDE, ...gemerkt(JETZT - 1, "gekuendigt") }, erwartet: UNGESEHEN },
  { fall: "gekündigt, ein früherer Auftrag mit anderem Zeitpunkt ist erledigt, der Kunde weiß, dass die Kündigung entfällt: aufheben", felder: { ...ZUM_PERIODENENDE, ...gemerkt(JETZT - 1, "laufend") }, hebtKuendigungAuf: true, erwartet: schritt("aufheben") },
  { fall: "derselbe Auftrag noch einmal, die Kündigung von damals steht noch: aufheben", felder: { ...ZUM_PERIODENENDE, ...gemerkt(JETZT, "gekuendigt") }, hebtKuendigungAuf: true, erwartet: schritt("aufheben") },
  { fall: "derselbe Auftrag noch einmal, die Kündigung von damals ist schon weg: nur merken, damit er keine spätere aufhebt", felder: gemerkt(JETZT, "gekuendigt"), hebtKuendigungAuf: true, erwartet: schritt("merken") },
  { fall: "derselbe Auftrag noch einmal, die Kündigung von damals ist weg und Starter seitdem vorgemerkt: Starter bleibt", felder: { ...DANACH_STARTER, ...gemerkt(JETZT, "gekuendigt") }, hebtKuendigungAuf: true, erwartet: schritt("merken") },
  { fall: "derselbe Auftrag noch einmal, gekündigt wurde erst danach: die Kündigung bleibt", felder: { ...ZUM_PERIODENENDE, ...gemerkt(JETZT, "laufend") }, hebtKuendigungAuf: true, erwartet: schritt("nichts") },
  { fall: "derselbe Auftrag noch einmal ohne Angabe zur Kündigung, gekündigt wurde erst danach: Erfolg, und die Kündigung bleibt", felder: { ...ZUM_PERIODENENDE, ...gemerkt(JETZT, "laufend") }, erwartet: schritt("nichts") },
  { fall: "derselbe Auftrag noch einmal, Starter wurde erst danach vorgemerkt: Starter bleibt", felder: { ...DANACH_STARTER, ...gemerkt(JETZT, "laufend") }, erwartet: schritt("nichts") },
  { fall: "eine Zahlung ist überfällig: erst bezahlen", felder: { status: "past_due" }, erwartet: NICHT_MOEGLICH },
  { fall: "gekündigt, und eine Rechnung ist unbezahlt: erst bezahlen", felder: { status: "unpaid", ...ZUM_PERIODENENDE }, hebtKuendigungAuf: true, erwartet: NICHT_MOEGLICH },
  { fall: "Starter ist vorgemerkt, und eine Zahlung ist überfällig: erst bezahlen", felder: { status: "past_due", ...DANACH_STARTER }, erwartet: NICHT_MOEGLICH },
  { fall: "danach kommt ein unbekannter Preis: unklar statt einer Erfolgsmeldung", felder: DANACH_UNBEKANNT, erwartet: UNKLAR },
]) {
  test(`Auftrag Pro, während Pro schon läuft, ${fall}`, () => {
    assert.deepEqual(schrittFuer({ felder, hebtKuendigungAuf }), erwartet);
  });
}

test("Auftrag Plus, während Plus schon läuft und Starter vorgemerkt ist: aufheben", () => {
  const laufend = laufendVon({ preis: PLUS, ...PLUS_DANACH_STARTER });
  assert.deepEqual(schrittImLaufendenTarif({ laufend, auftrag: { prorationDate: JETZT, liftsCancellation: false }, config: CONFIG, jetzt: JETZT }), schritt("aufheben"));
});

const vorhanden = (laufende, ...phases) => ({ id: "sub_sched_1", current_phase: { start_date: laufende.start_date, end_date: laufende.end_date }, phases });
const PRO_JETZT = phase(PRO, PERIODE);
const FRISCH_ANGELEGT = vorhanden(PRO_JETZT, PRO_JETZT);
const PRO_SEIT_LANGEM = phase(PRO, { beginn: VORPERIODE.beginn, ende: FOLGEPERIODE.ende });
const zeitplanFuer = (zeitplanBeiStripe, felder = {}, { ziel = "starter", config = CONFIG } = {}) =>
  herabstufungsZeitplan({ laufend: laufendVon({ preis: PRO, ...felder }), plan: ziel, zeitplan: zeitplanBeiStripe, config });

const PRO_DANN_STARTER = Object.freeze({
  end_behavior: "release",
  proration_behavior: "none",
  "default_settings[automatic_tax][enabled]": "true",
  "default_settings[default_payment_method]": "pm_visa",
  "phases[0][start_date]": String(PERIODE.beginn),
  "phases[0][end_date]": String(PERIODE.ende),
  "phases[0][items][0][price]": PRO.id,
  "phases[0][items][0][quantity]": "1",
  "phases[1][duration][interval]": "month",
  "phases[1][duration][interval_count]": "1",
  "phases[1][proration_behavior]": "none",
  "phases[1][items][0][price]": STARTER.id,
  "phases[1][items][0][quantity]": "1",
});

for (const { fall, beiStripe, beginn } of [
  { fall: "frisch angelegt, nur der laufende Monat", beiStripe: FRISCH_ANGELEGT, beginn: PERIODE.beginn },
  { fall: "eine Phase ist schon vorbei: sie entfällt", beiStripe: vorhanden(PRO_JETZT, phase(STARTER, VORPERIODE), PRO_JETZT), beginn: PERIODE.beginn },
  { fall: "Pro sollte im nächsten Monat weiterlaufen: Starter tritt an die Stelle", beiStripe: vorhanden(PRO_JETZT, PRO_JETZT, phase(PRO, FOLGEPERIODE)), beginn: PERIODE.beginn },
  { fall: "Pro begann früher und reicht über den bezahlten Monat hinaus: der Beginn bleibt, das Ende rückt vor", beiStripe: vorhanden(PRO_SEIT_LANGEM, PRO_SEIT_LANGEM), beginn: VORPERIODE.beginn },
]) {
  test(`Zeitplan für den Wechsel zu Starter, ${fall}; Pro gilt bis zum Ende des bezahlten Monats, danach Starter ohne Verrechnung und unbefristet`, () => {
    assert.deepEqual(zeitplanFuer(beiStripe), { id: "sub_sched_1", felder: { ...PRO_DANN_STARTER, "phases[0][start_date]": String(beginn) } });
  });
}

for (const { fall, laufend, ziel, beiStripe, erwartet } of [
  { fall: "von Pro zu Plus", laufend: PRO, ziel: "plus", beiStripe: FRISCH_ANGELEGT, erwartet: { jetzt: PRO.id, danach: PLUS.id } },
  { fall: "von Pro zu Plus, bisher war Starter vorgemerkt", laufend: PRO, ziel: "plus", beiStripe: vorhanden(PRO_JETZT, PRO_JETZT, phase(STARTER, FOLGEPERIODE)), erwartet: { jetzt: PRO.id, danach: PLUS.id } },
  { fall: "von Plus zu Starter", laufend: PLUS, ziel: "starter", beiStripe: vorhanden(phase(PLUS, PERIODE), phase(PLUS, PERIODE)), erwartet: { jetzt: PLUS.id, danach: STARTER.id } },
]) {
  test(`Zeitplan für den Wechsel zu einem kleineren Tarif, ${fall}: der bezahlte Monat bleibt, danach gilt genau der gewählte Tarif`, () => {
    const { felder } = zeitplanFuer(beiStripe, { preis: laufend }, { ziel });
    assert.deepEqual({ jetzt: felder["phases[0][items][0][price]"], danach: felder["phases[1][items][0][price]"] }, erwartet);
    assert.deepEqual(Object.keys(felder).filter((feld) => feld.startsWith("phases[2]")), []);
  });
}

test("Zeitplan für den Wechsel zu Starter, das Abo hat kein eigenes Zahlungsmittel: der Zeitplan nennt keines, Stripe bucht weiter von dem des Kunden ab", () => {
  const ohneKarte = Object.entries(PRO_DANN_STARTER).filter(([feld]) => feld !== "default_settings[default_payment_method]");
  assert.deepEqual(zeitplanFuer(FRISCH_ANGELEGT, { default_payment_method: null }).felder, Object.fromEntries(ohneKarte));
});

test("Zeitplan für den Wechsel zu Starter, das Abo weist keine Steuer aus: dabei bleibt es", () => {
  assert.equal(zeitplanFuer(FRISCH_ANGELEGT, { automatic_tax: { enabled: false } }).felder["default_settings[automatic_tax][enabled]"], "false");
});

for (const { art, kennung } of [
  { art: "discount", kennung: "di_treue" },
  { art: "coupon", kennung: "coupon_treue" },
  { art: "promotion_code", kennung: "promo_treue" },
]) {
  test(`Zeitplan für den Wechsel zu Starter, ein Rabatt läuft (${art}): er gilt für den Rest von Pro und danach für Starter`, () => {
    const mitRabatt = { ...PRO_JETZT, discounts: [{ discount: null, coupon: null, promotion_code: null, [art]: kennung }] };
    assert.deepEqual(zeitplanFuer(vorhanden(PRO_JETZT, mitRabatt)).felder, {
      ...PRO_DANN_STARTER,
      [`phases[0][discounts][0][${art}]`]: kennung,
      [`phases[1][discounts][0][${art}]`]: kennung,
    });
  });
}

test("Zeitplan für den Wechsel zu Starter, während kein Starter-Preis eingestellt ist: ein Fehler statt einer Phase ohne Preis", () => {
  assert.throws(() => zeitplanFuer(FRISCH_ANGELEGT, {}, { config: { billing: { ...CONFIG.billing, stripeStarterPriceId: "" } } }), /nicht schreibbar/);
});

test("Zeitplan für den Wechsel zu Starter, Stripe nennt kein Ende des bezahlten Monats: ein Fehler statt eines Zeitplans ohne Ende", () => {
  assert.throws(() => zeitplanFuer(FRISCH_ANGELEGT, { items: posten(PRO, null) }), /nicht schreibbar/);
});

const einrichtung = (felder) => ({ id: "seti_1", object: "setup_intent", customer: "cus_1", status: "succeeded", payment_method: "pm_neu", ...felder });
const NICHT_GEFUNDEN = Object.freeze({ ok: false, fehler: "setup_not_found" });
const UNVOLLSTAENDIG = Object.freeze({ ok: false, fehler: "setup_incomplete" });

for (const { fall, beiStripe, erwartet } of [
  { fall: "der Kunde hat es fertig eingerichtet: dieses", beiStripe: einrichtung(), erwartet: { ok: true, wert: "pm_neu" } },
  { fall: "Stripe kennt die Einrichtung nicht: nicht gefunden", beiStripe: null, erwartet: NICHT_GEFUNDEN },
  { fall: "sie gehört einem anderen Kunden: nicht gefunden", beiStripe: einrichtung({ customer: "cus_fremd" }), erwartet: NICHT_GEFUNDEN },
  { fall: "sie gehört niemandem: nicht gefunden", beiStripe: einrichtung({ customer: null }), erwartet: NICHT_GEFUNDEN },
  { fall: "sie gehört einem anderen und ist nicht fertig: nicht gefunden, denn ihr Stand geht den Kunden nichts an", beiStripe: einrichtung({ customer: "cus_fremd", status: "requires_action" }), erwartet: NICHT_GEFUNDEN },
  { fall: "noch nichts eingegeben: unvollständig", beiStripe: einrichtung({ status: "requires_payment_method", payment_method: null }), erwartet: UNVOLLSTAENDIG },
  { fall: "eingegeben, aber nicht bestätigt: unvollständig", beiStripe: einrichtung({ status: "requires_confirmation" }), erwartet: UNVOLLSTAENDIG },
  { fall: "die Bank wartet auf eine Freigabe: unvollständig", beiStripe: einrichtung({ status: "requires_action" }), erwartet: UNVOLLSTAENDIG },
  { fall: "Stripe prüft noch: unvollständig", beiStripe: einrichtung({ status: "processing" }), erwartet: UNVOLLSTAENDIG },
  { fall: "abgebrochen: unvollständig", beiStripe: einrichtung({ status: "canceled" }), erwartet: UNVOLLSTAENDIG },
  { fall: "gelungen, aber ohne Zahlungsmittel: unvollständig", beiStripe: einrichtung({ payment_method: null }), erwartet: UNVOLLSTAENDIG },
]) {
  test(`Welches neue Zahlungsmittel gilt für den Kunden? ${fall}`, () => {
    assert.deepEqual(eingerichtetesMittel(beiStripe, "cus_1"), erwartet);
  });
}

const PRO_MIT_ZUSATZ = Object.freeze({ data: [...posten(PRO).data, { ...posten(STARTER).data[0], id: "si_zusatz" }] });

for (const { fall, felder, erwartet } of [
  { fall: "kein Zeitplan am Abo: nein", felder: { preis: PRO }, erwartet: NICHTS_VORGEMERKT },
  { fall: "erster Monat nach dem Wechsel zu Starter, der Zeitplan hängt noch am Abo: nein, es folgt keine Phase mehr", felder: ALTER_ZEITPLAN, erwartet: NICHTS_VORGEMERKT },
  { fall: "die letzte Phase beginnt genau jetzt: nein, sie läuft schon", felder: { schedule: zeitplan(phase(STARTER, { beginn: JETZT, ende: PERIODE.ende })) }, erwartet: NICHTS_VORGEMERKT },
  { fall: "Starter ist vorgemerkt: ja, sonst zahlt die alte Karte den ersten Starter-Monat", felder: { preis: PRO, ...DANACH_STARTER }, erwartet: VORGEMERKT_STARTER },
  { fall: "Starter ist vorgemerkt, und davor liegt eine vergangene Phase: ja", felder: { preis: PRO, schedule: zeitplan(phase(STARTER, VORPERIODE), phase(PRO, PERIODE), phase(STARTER, FOLGEPERIODE)) }, erwartet: VORGEMERKT_STARTER },
  { fall: "am Abo hängt ein zweiter Posten, der verloren ginge: unklar", felder: { preis: PRO, items: PRO_MIT_ZUSATZ, ...DANACH_STARTER }, erwartet: UNKLAR },
  { fall: "das Abo ist gekündigt, neue Phasen würden die Kündigung löschen: unklar", felder: { preis: PRO, ...DANACH_STARTER, ...ZUM_PERIODENENDE }, erwartet: UNKLAR },
  { fall: "danach geht Pro weiter, nicht Starter: unklar", felder: { preis: PRO, ...DANACH_PRO }, erwartet: UNKLAR },
  { fall: "danach kommt ein unbekannter Preis: unklar", felder: { preis: PRO, ...DANACH_UNBEKANNT }, erwartet: UNKLAR },
  { fall: "Plus ist vorgemerkt: ja, und zwar auf Plus", felder: { preis: PRO, ...PRO_DANACH_PLUS }, erwartet: ok("plus") },
]) {
  test(`Neues Zahlungsmittel, muss Hermes auch den Zeitplan darauf umschreiben? ${fall}`, () => {
    assert.deepEqual(zeitplanZuErneuern(laufendVon(felder), CONFIG, JETZT), erwartet);
  });
}

const faellig = (offen) => ({ id: "in_1", created: PERIODE.beginn, currency: "eur", status: "open", total: 594, amount_due: 594, amount_remaining: offen });

for (const { fall, rechnungen, angekuendigt, erwartet } of [
  { fall: "genau der fällige Betrag: ja", rechnungen: [faellig(594)], angekuendigt: 594, erwartet: true },
  { fall: "ein Cent weniger: nein", rechnungen: [faellig(594)], angekuendigt: 593, erwartet: false },
  { fall: "nichts angekündigt: nein", rechnungen: [faellig(594)], angekuendigt: 0, erwartet: false },
  { fall: "zwei Rechnungen, beide angekündigt: ja", rechnungen: [faellig(594), faellig(594)], angekuendigt: 1188, erwartet: true },
  { fall: "zwei Rechnungen, nur eine angekündigt: nein", rechnungen: [faellig(594), faellig(594)], angekuendigt: 594, erwartet: false },
  { fall: "beide angekündigt, eine ist inzwischen bezahlt: ja", rechnungen: [faellig(594)], angekuendigt: 1188, erwartet: true },
  { fall: "der Rest, den ein Guthaben nicht deckt: ja", rechnungen: [faellig(200)], angekuendigt: 200, erwartet: true },
  { fall: "ein Cent weniger als dieser Rest: nein", rechnungen: [faellig(200)], angekuendigt: 199, erwartet: false },
  { fall: "nichts fällig und nichts angekündigt: ja", rechnungen: [], angekuendigt: 0, erwartet: true },
]) {
  test(`Darf Hermes die offenen Rechnungen abbuchen, weil der Kunde den Betrag kennt? ${fall}`, () => {
    assert.equal(betragAngekuendigt(rechnungen, angekuendigt), erwartet);
  });
}

for (const { fall, abgeschlossenAm, erwartet } of [
  { fall: "Stripe nennt den Vertragsschluss", abgeschlossenAm: 1_798_155_000, erwartet: "2026-12-24T23:30:00.000Z" },
  { fall: "Stripe nennt keinen Vertragsschluss, es gilt der Zeitpunkt des Abgleichs", abgeschlossenAm: null, erwartet: "2027-01-05T08:00:00.000Z" },
]) {
  test(`Datum in der Vertragsbestätigung, ${fall}: ${erwartet}`, () => {
    assert.equal(vertragsdatum(abgeschlossenAm, new Date("2027-01-05T08:00:00.000Z")).toISOString(), erwartet);
  });
}
