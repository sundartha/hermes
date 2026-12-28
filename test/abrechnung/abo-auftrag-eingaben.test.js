import assert from "node:assert/strict";
import { test } from "node:test";

import { PRO_AUFTRAG, STARTER_AUFTRAG } from "../../src/kundenkonto/abo-auftrag-eingaben.ts";

for (const { fall, koerper, liftsCancellation } of [
  { fall: "ohne Körper: nein", koerper: undefined, liftsCancellation: false },
  { fall: "ohne Angabe: nein", koerper: {}, liftsCancellation: false },
  { fall: "false: nein", koerper: { liftsCancellation: false }, liftsCancellation: false },
  { fall: "true: ja", koerper: { liftsCancellation: true }, liftsCancellation: true },
]) {
  test(`Wechsel zu Starter, darf er eine Kündigung aufheben? ${fall}`, () => {
    assert.deepEqual(STARTER_AUFTRAG.parse(koerper), { liftsCancellation });
  });
}

for (const wert of ["ja", "true", 1, null]) {
  test(`Wechsel zu Starter: liftsCancellation ${JSON.stringify(wert)} ist ungültig, denn nur wahr oder falsch hebt eine Kündigung auf oder nicht`, () => {
    assert.equal(STARTER_AUFTRAG.safeParse({ liftsCancellation: wert }).success, false);
  });
}

const VORSCHAU_VOM = 1767312000;

for (const { fall, koerper, erwartet } of [
  { fall: "nur der Zeitpunkt der Vorschau: eine Kündigung hebt er nicht auf", koerper: { prorationDate: VORSCHAU_VOM }, erwartet: { prorationDate: VORSCHAU_VOM, liftsCancellation: false } },
  { fall: "der Kunde weiß, dass seine Kündigung entfällt", koerper: { prorationDate: VORSCHAU_VOM, liftsCancellation: true }, erwartet: { prorationDate: VORSCHAU_VOM, liftsCancellation: true } },
  {
    fall: "fremder Kunde, fremdes Abo, eigener Preis und Betrag: davon kommt nichts an",
    koerper: { prorationDate: VORSCHAU_VOM, customer: "cus_fremd", subscription: "sub_fremd", price: "price_starter", amountCents: 1 },
    erwartet: { prorationDate: VORSCHAU_VOM, liftsCancellation: false },
  },
]) {
  test(`Wechsel zu Pro, was Hermes aus der Anfrage übernimmt, ${fall}`, () => {
    assert.deepEqual(PRO_AUFTRAG.parse(koerper), erwartet);
  });
}

for (const { fall, koerper } of [
  { fall: "ohne Körper", koerper: undefined },
  { fall: "ohne Zeitpunkt der Vorschau", koerper: {} },
  { fall: "leerer Zeitpunkt", koerper: { prorationDate: null } },
  { fall: "Zeitpunkt als Text", koerper: { prorationDate: "gestern" } },
  { fall: "Zeitpunkt keine ganze Zahl", koerper: { prorationDate: VORSCHAU_VOM - 0.5 } },
  { fall: "liftsCancellation als Text", koerper: { prorationDate: VORSCHAU_VOM, liftsCancellation: "ja" } },
  { fall: "liftsCancellation als Zahl", koerper: { prorationDate: VORSCHAU_VOM, liftsCancellation: 1 } },
  { fall: "liftsCancellation leer", koerper: { prorationDate: VORSCHAU_VOM, liftsCancellation: null } },
]) {
  test(`Wechsel zu Pro, ${fall}: ungültig, denn ohne die gezeigte Vorschau und eine klare Angabe bucht Hermes nichts ab`, () => {
    assert.equal(PRO_AUFTRAG.safeParse(koerper).success, false);
  });
}
