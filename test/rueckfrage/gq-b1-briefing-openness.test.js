import { test } from "node:test";
import assert from "node:assert/strict";

import { MCP_CONSULT_INSTRUCTIONS } from "../../src/mcp/mcp-server-info.js";
import { captureToolDescriptions } from "../gemeinsam/werkzeug-registrierung.js";
import { HOECHSTZAHL } from "../helpers/hoechstzahl-in-texten.mjs";

const PLACE_CALL = "place_call";
const DECKEL_OHNE_KANAL = 7600;
const DECKEL_MIT_KANAL = 8000;
const SEKUNDENZAHL = /\d+\s*(s|sec|seconds)\b/i;

const ohneKanal = captureToolDescriptions();
const mitKanal = captureToolDescriptions({ consultAllowed: true });

const werkzeuge = (texte) => [...texte.keys()].filter((pfad) => !pfad.includes("."));
const placeCallTexte = (texte) => [...texte].filter(([pfad]) => pfad.split(".")[0] === PLACE_CALL);
const zeichen = (texte) => placeCallTexte(texte).reduce((summe, [, text]) => summe + text.length, 0);

const rueckfrageWerkzeuge = werkzeuge(mitKanal).filter((name) => !werkzeuge(ohneKanal).includes(name));
const nenntRueckfrage = ([, text]) => rueckfrageWerkzeuge.some((name) => text.includes(name));

test("Ohne Rueckfrage-Kanal nennt kein Text von place_call ein Rueckfrage-Werkzeug, das der Assistent gar nicht hat", () => {
  assert.notDeepEqual(rueckfrageWerkzeuge, [], "der Kanal bringt eigene Werkzeuge mit");
  assert.deepEqual(placeCallTexte(ohneKanal).filter(nenntRueckfrage), []);
});

test("Mit Rueckfrage-Kanal erfaehrt der Assistent bei place_call, mit welchem Werkzeug ihn Rueckfragen erreichen", () => {
  assert.ok(nenntRueckfrage([PLACE_CALL, mitKanal.get(PLACE_CALL)]), mitKanal.get(PLACE_CALL));
});

test("Die Texte von place_call bleiben unter dem Zeichen-Deckel", () => {
  assert.ok(zeichen(ohneKanal) <= DECKEL_OHNE_KANAL, `ohne Kanal: ${zeichen(ohneKanal)} von ${DECKEL_OHNE_KANAL} Zeichen`);
  assert.ok(zeichen(mitKanal) <= DECKEL_MIT_KANAL, `mit Kanal: ${zeichen(mitKanal)} von ${DECKEL_MIT_KANAL} Zeichen`);
});

for (const [wo, text] of [
  ["Der Text von place_call", mitKanal.get(PLACE_CALL)],
  ["Die Anweisung des Servers", MCP_CONSULT_INSTRUCTIONS],
]) {
  test(`${wo} nennt fuer Rueckfragen weder eine Hoechstzahl noch eine Frist in Sekunden, die nicht zugesagt ist`, () => {
    assert.doesNotMatch(text, HOECHSTZAHL.en);
    assert.doesNotMatch(text, SEKUNDENZAHL);
  });
}
