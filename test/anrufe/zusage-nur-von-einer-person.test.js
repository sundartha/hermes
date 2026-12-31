import assert from "node:assert/strict";
import { test } from "node:test";

import { gegenseitenUrteil } from "../../src/elevenlabs/llm/gegenseiten-urteil.ts";

const FAELLE = [
  { fall: "Hat eine Person zugesagt, steht ihre Zusage im Ergebnis", reached: "person", zusage: { kind: "agreed", text: "Der Termin steht." } },
  { fall: "Kam nur die Ansage einer Mailbox, steht keine Zusage im Ergebnis", reached: "mailbox", zusage: null },
  { fall: "Wurde niemand erreicht, steht keine Zusage im Ergebnis", reached: "nobody", zusage: null },
];

for (const { fall, reached, zusage } of FAELLE)
  test(fall, () => {
    const urteil = gegenseitenUrteil(
      { reached, counterparty_answer: { kind: "agreed", text: "Der Termin steht.", quote: "Wir halten den Termin frei." } },
      [{ role: "user", text: "Wir halten den Termin frei." }],
    );
    assert.deepEqual(urteil, { reached, counterpartyAnswer: zusage });
  });

const FRAGE = { role: "agent", text: "Passt Ihnen Dienstag um 10 Uhr?" };
const ZUSAGE = [FRAGE, { role: "user", text: "Ja, Dienstag um 10 Uhr passt, das ist fest eingetragen." }];
const ABSAGE = [FRAGE, { role: "user", text: "Nein, einen Termin vergeben wir nicht." }];
const STRASSE = [FRAGE, { role: "user", text: "Ja, die Strasse passt." }];
const ZUGESAGT = { kind: "agreed", text: "Der Termin steht." };
const ABGELEHNT = { kind: "declined", text: "Es gibt keinen Termin." };

const BELEGE = [
  { fall: "Eine Zusage, deren Zitat nur in Großschreibung und Leerraum abweicht, zählt", gespraech: ZUSAGE, antwort: { ...ZUGESAGT, quote: "  DIENSTAG   um 10 Uhr\npasst " }, zaehlt: ZUGESAGT },
  { fall: "Eine Absage mit wörtlichem Zitat der Gegenseite zählt", gespraech: ABSAGE, antwort: { ...ABGELEHNT, quote: "einen Termin vergeben wir nicht" }, zaehlt: ABGELEHNT },
  { fall: "Eine Zusage ohne Zitat zählt nicht", gespraech: ZUSAGE, antwort: ZUGESAGT, zaehlt: null },
  { fall: "Eine Zusage mit leerem Zitat zählt nicht", gespraech: ZUSAGE, antwort: { ...ZUGESAGT, quote: "   " }, zaehlt: null },
  { fall: "Eine Zusage mit erfundenem Zitat zählt nicht", gespraech: ZUSAGE, antwort: { ...ZUGESAGT, quote: "Mittwoch um 9 Uhr passt" }, zaehlt: null },
  { fall: "Eine Zusage, die nur der Agent ausgesprochen hat, zählt nicht", gespraech: ZUSAGE, antwort: { ...ZUGESAGT, quote: "Passt Ihnen Dienstag" }, zaehlt: null },
  { fall: "Eine Zusage, deren Zitat Wörter zusammenzieht, zählt nicht", gespraech: ZUSAGE, antwort: { ...ZUGESAGT, quote: "10Uhr passt" }, zaehlt: null },
  { fall: "Eine Zusage mit Straße statt Strasse im Zitat zählt nicht", gespraech: STRASSE, antwort: { ...ZUGESAGT, quote: "Straße passt" }, zaehlt: null },
  { fall: "Eine Absage ohne Zitat zählt nicht", gespraech: ABSAGE, antwort: ABGELEHNT, zaehlt: null },
  { fall: "Eine Absage mit erfundenem Zitat zählt nicht", gespraech: ABSAGE, antwort: { ...ABGELEHNT, quote: "Wir haben geschlossen" }, zaehlt: null },
  { fall: "Eine Absage, die nur der Agent ausgesprochen hat, zählt nicht", gespraech: ABSAGE, antwort: { ...ABGELEHNT, quote: "Passt Ihnen Dienstag" }, zaehlt: null },
  { fall: "Eine Antwort, die weder Zusage noch Absage ist, zählt nicht", gespraech: ZUSAGE, antwort: { kind: "maybe", text: "Der Termin steht.", quote: "Dienstag um 10 Uhr passt" }, zaehlt: null },
  { fall: "Eine belegte Zusage ohne Text zählt nicht", gespraech: ZUSAGE, antwort: { kind: "agreed", text: " ", quote: "Dienstag um 10 Uhr passt" }, zaehlt: null },
  { fall: "Eine Antwort als bloßer Text zählt nicht", gespraech: ZUSAGE, antwort: "agreed", zaehlt: null },
  { fall: "Keine Antwort zählt nicht", gespraech: ZUSAGE, antwort: null, zaehlt: null },
];

for (const { fall, gespraech, antwort, zaehlt } of BELEGE)
  test(fall, () => {
    assert.deepEqual(gegenseitenUrteil({ reached: "person", counterparty_answer: antwort }, gespraech), { reached: "person", counterpartyAnswer: zaehlt });
  });
