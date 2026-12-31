import assert from "node:assert/strict";
import { test } from "node:test";

import { HERABSTUFUNG, HOCHSTUFUNG, HOEHERER_TARIF, ZAHLUNGSMITTEL_AUFTRAG } from "../../src/kundenkonto/abo-auftrag-eingaben.ts";

for (const { fall, koerper, liftsCancellation } of [
  { fall: "ohne Körper: nein", koerper: undefined, liftsCancellation: false },
  { fall: "ohne Angabe: nein", koerper: {}, liftsCancellation: false },
  { fall: "false: nein", koerper: { liftsCancellation: false }, liftsCancellation: false },
  { fall: "true: ja", koerper: { liftsCancellation: true }, liftsCancellation: true },
]) {
  test(`Wechsel zu Starter, darf er eine Kündigung aufheben? ${fall}`, () => {
    assert.deepEqual(HERABSTUFUNG.parse(koerper), { plan: "starter", liftsCancellation });
  });
}

for (const { was, schema, koerper, erwartet } of [
  { was: "Wechsel nach unten zu Plus", schema: HERABSTUFUNG, koerper: { plan: "plus" }, erwartet: { plan: "plus", liftsCancellation: false } },
  { was: "Wechsel nach oben zu Plus", schema: HOCHSTUFUNG, koerper: { plan: "plus", prorationDate: 1767312000, creditCents: 500 }, erwartet: { plan: "plus", prorationDate: 1767312000, creditCents: 500, liftsCancellation: false } },
  { was: "Vorschau, Abbruch oder Bleiben mit Plus", schema: HOEHERER_TARIF, koerper: { plan: "plus" }, erwartet: { plan: "plus" } },
  { was: "Vorschau, Abbruch oder Bleiben aus einer alten Seite ohne Angabe: Pro", schema: HOEHERER_TARIF, koerper: undefined, erwartet: { plan: "business" } },
]) {
  test(`Welcher Tarif ist gemeint? ${was}`, () => {
    assert.deepEqual(schema.parse(koerper), erwartet);
  });
}

for (const { was, schema, koerper } of [
  { was: "nach unten zu Pro, dem größten Tarif", schema: HERABSTUFUNG, koerper: { plan: "business" } },
  { was: "nach oben zu Starter, dem kleinsten Tarif", schema: HOCHSTUFUNG, koerper: { plan: "starter", prorationDate: 1767312000, creditCents: 500 } },
  { was: "zu einem Tarif, den es nicht gibt", schema: HOCHSTUFUNG, koerper: { plan: "enterprise", prorationDate: 1767312000, creditCents: 500 } },
  { was: "zu Plus, ohne zu sagen, welchen Abzug der Kunde gesehen hat", schema: HOCHSTUFUNG, koerper: { plan: "plus", prorationDate: 1767312000 } },
  { was: "zu Plus mit einem negativen Abzug", schema: HOCHSTUFUNG, koerper: { plan: "plus", prorationDate: 1767312000, creditCents: -1 } },
  { was: "Bleiben bei Starter, unter dem es nichts gibt", schema: HOEHERER_TARIF, koerper: { plan: "starter" } },
]) {
  test(`Wechsel ${was}: ungültig`, () => {
    assert.equal(schema.safeParse(koerper).success, false);
  });
}

for (const wert of ["ja", "true", 1, null]) {
  test(`Wechsel zu Starter: liftsCancellation ${JSON.stringify(wert)} ist ungültig, denn nur wahr oder falsch hebt eine Kündigung auf oder nicht`, () => {
    assert.equal(HERABSTUFUNG.safeParse({ liftsCancellation: wert }).success, false);
  });
}

const VORSCHAU_VOM = 1767312000;

for (const { fall, koerper, erwartet } of [
  { fall: "nur Zeitpunkt und Abzug der Vorschau: eine Kündigung hebt er nicht auf", koerper: { prorationDate: VORSCHAU_VOM, creditCents: 500 }, erwartet: { plan: "business", prorationDate: VORSCHAU_VOM, creditCents: 500, liftsCancellation: false } },
  { fall: "der Kunde weiß, dass seine Kündigung entfällt", koerper: { prorationDate: VORSCHAU_VOM, creditCents: 500, liftsCancellation: true }, erwartet: { plan: "business", prorationDate: VORSCHAU_VOM, creditCents: 500, liftsCancellation: true } },
  {
    fall: "fremder Kunde, fremdes Abo, eigener Preis und Betrag: davon kommt nichts an",
    koerper: { prorationDate: VORSCHAU_VOM, creditCents: 500, customer: "cus_fremd", subscription: "sub_fremd", price: "price_starter", amountCents: 1 },
    erwartet: { plan: "business", prorationDate: VORSCHAU_VOM, creditCents: 500, liftsCancellation: false },
  },
]) {
  test(`Wechsel zu Pro, was Hermes aus der Anfrage übernimmt, ${fall}`, () => {
    assert.deepEqual(HOCHSTUFUNG.parse(koerper), erwartet);
  });
}

for (const { fall, koerper } of [
  { fall: "ohne Körper", koerper: undefined },
  { fall: "ohne Zeitpunkt der Vorschau", koerper: { creditCents: 500 } },
  { fall: "leerer Zeitpunkt", koerper: { prorationDate: null, creditCents: 500 } },
  { fall: "Zeitpunkt als Text", koerper: { prorationDate: "gestern", creditCents: 500 } },
  { fall: "Zeitpunkt keine ganze Zahl", koerper: { prorationDate: 1767312000.5, creditCents: 500 } },
  { fall: "Abzug mit einem halben Cent", koerper: { prorationDate: VORSCHAU_VOM, creditCents: 499.5 } },
  { fall: "liftsCancellation als Text", koerper: { prorationDate: VORSCHAU_VOM, creditCents: 500, liftsCancellation: "ja" } },
  { fall: "liftsCancellation als Zahl", koerper: { prorationDate: VORSCHAU_VOM, creditCents: 500, liftsCancellation: 1 } },
  { fall: "liftsCancellation leer", koerper: { prorationDate: VORSCHAU_VOM, creditCents: 500, liftsCancellation: null } },
]) {
  test(`Wechsel zu Pro, ${fall}: ungültig, denn ohne die gezeigte Vorschau und eine klare Angabe bucht Hermes nichts ab`, () => {
    assert.equal(HOCHSTUFUNG.safeParse(koerper).success, false);
  });
}

test("Zahlungsmittel übernehmen: aus der Anfrage gilt nur die Kennung der Einrichtung und der angekündigte Betrag, ohne Angabe 0 Cent", () => {
  assert.deepEqual(ZAHLUNGSMITTEL_AUFTRAG.parse({ setupIntentId: "seti_abc", customer: "cus_fremd", payment_method: "pm_fremd" }), { setupIntentId: "seti_abc", announcedCents: 0 });
});

for (const { fall, koerper } of [
  { fall: "ohne Körper", koerper: undefined },
  { fall: "ohne Kennung", koerper: {} },
  { fall: "leere Kennung", koerper: { setupIntentId: "" } },
  { fall: "eine Zahl", koerper: { setupIntentId: 7 } },
  { fall: "nur der Vorsatz", koerper: { setupIntentId: "seti_" } },
  { fall: "ein Zahlungsmittel statt einer Einrichtung", koerper: { setupIntentId: "pm_abc" } },
  { fall: "etwas vor der Kennung", koerper: { setupIntentId: "xseti_abc" } },
  { fall: "ein Pfad hinter der Kennung, der bei Stripe woanders hinführte", koerper: { setupIntentId: "seti_a/b" } },
]) {
  test(`Zahlungsmittel übernehmen, ${fall}: ungültig`, () => {
    assert.equal(ZAHLUNGSMITTEL_AUFTRAG.safeParse(koerper).success, false);
  });
}

for (const announcedCents of [0, 594]) {
  test(`Zahlungsmittel übernehmen: ${announcedCents} Cent sind ein gültiger angekündigter Betrag`, () => {
    assert.deepEqual(ZAHLUNGSMITTEL_AUFTRAG.parse({ setupIntentId: "seti_abc", announcedCents }), { setupIntentId: "seti_abc", announcedCents });
  });
}

for (const { fall, announcedCents } of [
  { fall: "negativ", announcedCents: -1 },
  { fall: "ein halber Cent", announcedCents: 1.5 },
  { fall: "eine Zahl als Text", announcedCents: "594" },
  { fall: "leer", announcedCents: null },
]) {
  test(`Zahlungsmittel übernehmen, der angekündigte Betrag ist ${fall}: ungültig, denn danach entscheidet sich, was Hermes abbucht`, () => {
    assert.equal(ZAHLUNGSMITTEL_AUFTRAG.safeParse({ setupIntentId: "seti_abc", announcedCents }).success, false);
  });
}
