import assert from "node:assert/strict";
import { test } from "node:test";

import { felderZumZuruecknehmen, mussGekuendigtWerden, proVorschauWeg, wechselbetragAus } from "../../src/billing/abo-entscheidung.ts";
import { UNBEKANNTER_PREIS, VORPERIODE, laufendVon, phase, posten, zeitplan } from "../gemeinsam/laufendes-abo.js";
import { FOLGEPERIODE, PERIODE, PRO, STARTER } from "../gemeinsam/stripe-bestand.js";

const JETZT = PERIODE.beginn + 86_400;
const CONFIG = Object.freeze({ billing: { stripeStarterPriceId: STARTER.id, stripeBusinessPriceId: PRO.id } });
const ZUM_PERIODENENDE = Object.freeze({ cancel_at_period_end: true, cancel_at: PERIODE.ende });
const NICHT_MOEGLICH = Object.freeze({ ok: false, fehler: "upgrade_not_possible" });
const UNKLAR = Object.freeze({ ok: false, fehler: "subscription_unclear" });

const zweiPosten = { data: [...posten(STARTER).data, { ...posten(PRO).data[0], id: "si_zusatz" }] };
const wegFuer = (felder, config = CONFIG) => proVorschauWeg({ laufend: laufendVon(felder), config, jetzt: JETZT });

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
    assert.deepEqual(wegFuer({ preis: PRO, ...felder }), { ok: true, wert: { vorschau: { amountCents: 0, currency: "eur", prorationDate: JETZT } } });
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
    assert.deepEqual(wegFuer(felder, config), erwartet);
  });
}

const zeile = (amount, parent) => ({ object: "line_item", amount, currency: "eur", parent });
const teilbetrag = (amount) => zeile(amount, { type: "subscription_item_details", subscription_item_details: { proration: true } });
const MONATSPREIS = zeile(999, { type: "subscription_item_details", subscription_item_details: { proration: false } });
const FREMDER_POSTEN = zeile(500, { type: "invoice_item_details", invoice_item_details: { proration: false }, subscription_item_details: null });

const antwortVonStripe = ({ data = [teilbetrag(-200), teilbetrag(597)], has_more = false } = {}) => ({
  object: "invoice",
  total: 397,
  amount_due: 297,
  currency: "eur",
  lines: { object: "list", has_more, data },
});
const WECHSEL = Object.freeze({ abo: "sub_1", prorationDate: JETZT });

test("Betrag des Wechsels zu Pro: der Kunde sieht, was heute abgebucht wird, nicht die Rechnungssumme vor dem Guthaben", () => {
  assert.deepEqual(wechselbetragAus(antwortVonStripe(), WECHSEL), { amountCents: 297, currency: "eur", prorationDate: JETZT });
});

for (const { fall, antwort } of [
  { fall: "neben den Teilbeträgen ein voller Monatspreis steht", antwort: antwortVonStripe({ data: [teilbetrag(397), MONATSPREIS] }) },
  { fall: "ein Posten dabei ist, der nicht zum Wechsel gehört", antwort: antwortVonStripe({ data: [teilbetrag(397), FREMDER_POSTEN] }) },
  { fall: "keine Zeile den Betrag erklärt", antwort: antwortVonStripe({ data: [] }) },
  { fall: "Stripe mehr Zeilen hat, als es mitschickt", antwort: antwortVonStripe({ has_more: true }) },
]) {
  test(`Betrag des Wechsels zu Pro: ein Fehler statt eines falschen Betrags, wenn ${fall}`, () => {
    assert.throws(() => wechselbetragAus(antwort, WECHSEL), /ohne sicheren Betrag/);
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
