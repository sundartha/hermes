import { test } from "node:test";
import assert from "node:assert/strict";
import { lookupFactsFrom, sanitizeLookupQuery } from "../../src/elevenlabs/research/lookup-guard.ts";

const CALL = Object.freeze({
  to: "+4915112345678",
  transcript: [
    { role: "agent", text: "Guten Tag, ich rufe wegen eines Termins an." },
    { role: "caller", text: "Wir haben diese Woche nur noch am Freitag einen Platz frei." },
  ],
});

test("AL-P10b-G6: Zitatspannen werden entfernt, der Rest bleibt zulaessig", () => {
  const cleaned = sanitizeLookupQuery('Er sagt "das ist zu teuer" - Preis Herrenhaarschnitt', CALL);
  assert.ok(cleaned);
  assert.ok(!/["'„“”«»‚‘’]/.test(cleaned), `Anfuehrungszeichen uebrig: ${cleaned}`);
  assert.ok(!cleaned.includes("das ist zu teuer"), `Zitat uebrig: ${cleaned}`);
  assert.ok(cleaned.includes("Preis Herrenhaarschnitt"));
});

test("AL-P10b-G8: leere und nicht-String-Queries werden abgelehnt", () => {
  for (const bad of ["", "   ", '""', null, undefined, 42, { query: "x" }]) {
    assert.equal(sanitizeLookupQuery(bad, CALL), null, `nicht abgelehnt: ${bad}`);
  }
});

test("AL-P10b-G9: Liefert die Suche keine Liste, gibt es keine Fakten", () => {
  assert.deepEqual(lookupFactsFrom(null), []);
  assert.deepEqual(lookupFactsFrom(undefined), []);
  assert.deepEqual(lookupFactsFrom("text"), []);
  assert.deepEqual(lookupFactsFrom(7), []);
  assert.deepEqual(lookupFactsFrom({ facts: [] }), []);
});

test("AL-P10b-G10: Ein Fakt ohne Leerzeichen wird bei 200 Zeichen gekappt", () => {
  assert.deepEqual(lookupFactsFrom(["z".repeat(500)]), ["z".repeat(200)]);
});
