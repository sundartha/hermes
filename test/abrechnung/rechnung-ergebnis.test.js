import assert from "node:assert/strict";
import { test } from "node:test";

import { antwortZurZahlung, befundAus, koennteNeuesMittelBelasten, mussStorniertWerden, unbestaetigteZahlung, zahlungUnterwegs } from "../../src/billing/rechnung-ergebnis.ts";

const versuch = (zahlung, status = "open") => ({ object: "invoice_payment", status, payment: { type: "payment_intent", payment_intent: { object: "payment_intent", client_secret: "pi_1_secret_erfunden", ...zahlung } } });
const rechnung = (status, ...versuche) => ({ id: "in_wechsel", object: "invoice", status, payments: { object: "list", has_more: false, data: versuche } });

const BEZAHLT = rechnung("paid", versuch({ status: "succeeded" }, "paid"));
const LAEUFT = rechnung("open", versuch({ status: "processing" }));
const EINGEGANGEN = rechnung("open", versuch({ status: "succeeded" }));
const ZWEITER_VERSUCH_LAEUFT = rechnung("open", versuch({ status: "canceled" }, "canceled"), versuch({ status: "processing" }));
const FREIGABE = rechnung("open", versuch({ status: "requires_action" }));
const ABGELEHNT = rechnung("open", versuch({ status: "requires_payment_method" }));
const NIE_BESTAETIGT = rechnung("open", versuch({ id: "pi_1", status: "requires_confirmation", payment_method: "pm_klarna" }));
const ABGEBROCHEN = rechnung("open", versuch({ status: "canceled" }));
const STORNIERT = rechnung("void", versuch({ status: "canceled" }, "canceled"));

const IN_ARBEIT = Object.freeze({ ok: true, wert: { status: "processing" } });
const GESCHEITERT = Object.freeze({ ok: false, fehler: "payment_failed" });

for (const { fall, beiStripe, antwort } of [
  { fall: "die Rechnung ist bezahlt, das Abo zeigt es nur noch nicht: in Arbeit", beiStripe: BEZAHLT, antwort: IN_ARBEIT },
  { fall: "die Zahlung läuft noch: in Arbeit", beiStripe: LAEUFT, antwort: IN_ARBEIT },
  { fall: "die Zahlung ist da, die Rechnung noch offen: in Arbeit", beiStripe: EINGEGANGEN, antwort: IN_ARBEIT },
  { fall: "nach einem abgebrochenen Versuch läuft ein zweiter: in Arbeit", beiStripe: ZWEITER_VERSUCH_LAEUFT, antwort: IN_ARBEIT },
  { fall: "die Bank verlangt eine Freigabe: er bekommt, was er dafür braucht", beiStripe: FREIGABE, antwort: { ok: true, wert: { status: "requires_action", clientSecret: "pi_1_secret_erfunden" } } },
  { fall: "die Karte ist abgelehnt: gescheitert", beiStripe: ABGELEHNT, antwort: GESCHEITERT },
  { fall: "die Zahlung ist abgebrochen: gescheitert", beiStripe: ABGEBROCHEN, antwort: GESCHEITERT },
  { fall: "die Zahlung wurde nie bestätigt, es ist kein Geld geflossen: gescheitert", beiStripe: NIE_BESTAETIGT, antwort: GESCHEITERT },
  { fall: "die Rechnung ist storniert: gescheitert", beiStripe: STORNIERT, antwort: GESCHEITERT },
]) {
  test(`Was der Kunde über seine Zahlung erfährt, ${fall}`, () => {
    assert.deepEqual(antwortZurZahlung(befundAus(beiStripe)), antwort);
  });
}

for (const { fall, beiStripe, unterwegs } of [
  { fall: "die Rechnung ist bezahlt: ja", beiStripe: BEZAHLT, unterwegs: true },
  { fall: "die Zahlung läuft noch: ja", beiStripe: LAEUFT, unterwegs: true },
  { fall: "nach einem abgebrochenen Versuch läuft ein zweiter: ja", beiStripe: ZWEITER_VERSUCH_LAEUFT, unterwegs: true },
  { fall: "die Bank wartet auf eine Freigabe, ein neuer Auftrag darf sie ersetzen: nein", beiStripe: FREIGABE, unterwegs: false },
  { fall: "die Karte ist abgelehnt: nein", beiStripe: ABGELEHNT, unterwegs: false },
  { fall: "die Zahlung ist abgebrochen: nein", beiStripe: ABGEBROCHEN, unterwegs: false },
  { fall: "die Zahlung wurde nie bestätigt: nein", beiStripe: NIE_BESTAETIGT, unterwegs: false },
  { fall: "die Rechnung ist storniert: nein", beiStripe: STORNIERT, unterwegs: false },
]) {
  test(`Ist schon Geld unterwegs, so dass Hermes kein zweites Mal abbuchen darf? ${fall}`, () => {
    assert.equal(zahlungUnterwegs(befundAus(beiStripe)), unterwegs);
  });
}

for (const { fall, beiStripe, stornieren } of [
  { fall: "die Karte ist abgelehnt, eine später hinterlegte Karte soll den alten Wechsel nicht bezahlen: ja", beiStripe: ABGELEHNT, stornieren: true },
  { fall: "die Zahlung ist abgebrochen: ja", beiStripe: ABGEBROCHEN, stornieren: true },
  { fall: "die Zahlung wurde nie bestätigt: ja", beiStripe: NIE_BESTAETIGT, stornieren: true },
  { fall: "der Kunde kann die Zahlung noch freigeben: nein", beiStripe: FREIGABE, stornieren: false },
  { fall: "die Zahlung läuft noch: nein", beiStripe: LAEUFT, stornieren: false },
  { fall: "die Rechnung ist bezahlt: nein", beiStripe: BEZAHLT, stornieren: false },
  { fall: "die Rechnung ist schon storniert: nein", beiStripe: STORNIERT, stornieren: false },
]) {
  test(`Muss Hermes die Rechnung für den Wechsel stornieren? ${fall}`, () => {
    assert.equal(mussStorniertWerden(befundAus(beiStripe)), stornieren);
  });
}

for (const { fall, beiStripe, erwartet } of [
  { fall: "der Kunde könnte die Zahlung noch freigeben: ja", beiStripe: FREIGABE, erwartet: true },
  { fall: "die Karte ist abgelehnt, die Rechnung aber offen: ja", beiStripe: ABGELEHNT, erwartet: true },
  { fall: "die Zahlung ist abgebrochen, die Rechnung aber offen: ja", beiStripe: ABGEBROCHEN, erwartet: true },
  { fall: "die alte Karte bezahlt sie gerade: nein", beiStripe: LAEUFT, erwartet: false },
  { fall: "die alte Karte hat sie bezahlt: nein", beiStripe: BEZAHLT, erwartet: false },
  { fall: "sie ist doch storniert: nein", beiStripe: STORNIERT, erwartet: false },
]) {
  test(`Die Rechnung für den Wechsel ließ sich nicht stornieren, könnte ein neues Zahlungsmittel sie noch bezahlen? ${fall}`, () => {
    assert.equal(koennteNeuesMittelBelasten(befundAus(beiStripe)), erwartet);
  });
}

for (const { fall, beiStripe, erwartet } of [
  { fall: "Klarna wartet auf die Bestätigung: ja, diese Zahlung mit ihrem Zahlungsmittel", beiStripe: NIE_BESTAETIGT, erwartet: { zahlung: "pi_1", zahlungsmittel: "pm_klarna" } },
  { fall: "die Bank wartet auf den Kunden: nein", beiStripe: FREIGABE, erwartet: null },
  { fall: "die Rechnung ist bezahlt: nein", beiStripe: BEZAHLT, erwartet: null },
  { fall: "die Rechnung ist abgeschrieben: nein", beiStripe: rechnung("uncollectible"), erwartet: null },
  { fall: "zur offenen Rechnung gibt es keine Zahlung: nein", beiStripe: rechnung("open"), erwartet: null },
]) {
  test(`Muss Hermes die Zahlung noch bestätigen? ${fall}`, () => {
    assert.deepEqual(unbestaetigteZahlung(beiStripe), erwartet);
  });
}

test("Eine offene Rechnung ohne Zahlung: ein Fehler, der die Rechnung nennt, statt einer geratenen Antwort", () => {
  assert.throws(() => befundAus(rechnung("open")), /in_wechsel/);
});
