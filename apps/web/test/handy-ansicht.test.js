import assert from "node:assert/strict";
import { test } from "node:test";
import { handyAnsicht } from "../src/lib/handy-ansicht.js";

const HERMES = "+14155550123";
const STORED = "+49 151 ••• 23";
const WAITING = { stand: "wartet", nummer: null };
const HIDDEN = { stand: "unterdrueckt", nummer: null };
const SEEN = { stand: "gesehen", nummer: "+4915112345623" };

for (const [situation, hermesNummer, privateNumber, handyFenster, expected] of [
  ["Noch nichts verbunden", HERMES, null, null, "nicht_verbunden"],
  ["Handy verbunden", HERMES, STORED, null, "verbunden"],
  ["Hermes wartet auf den ersten Anruf", HERMES, null, WAITING, "wartet"],
  ["Der Anrufer war unterdrückt", HERMES, null, HIDDEN, "unterdrueckt"],
  ["Hermes hat eine Nummer gesehen", HERMES, null, SEEN, "gesehen"],
  ["Beim Ändern wartet Hermes auf den Anruf", HERMES, STORED, WAITING, "wartet"],
  ["Beim Ändern war der Anrufer unterdrückt", HERMES, STORED, HIDDEN, "unterdrueckt"],
  ["Beim Ändern hat Hermes eine Nummer gesehen", HERMES, STORED, SEEN, "gesehen"],
  ["Ohne Hermes-Nummer und ohne Handy", "", null, null, "nicht_verbunden"],
  ["Ohne Hermes-Nummer, Handy verbunden", "", STORED, null, "verbunden"],
  ["Ohne Hermes-Nummer gibt es niemanden anzurufen, auch wenn noch ein Fenster offen ist", "", null, WAITING, "nicht_verbunden"],
  ["Ohne Hermes-Nummer bleibt das Handy verbunden, auch wenn noch ein Fenster offen ist", "", STORED, SEEN, "verbunden"],
]) {
  test(`Fenster „Dein Handy“: ${situation} → ${expected}`, () => {
    assert.equal(handyAnsicht({ hermesNummer, privateNumber, handyFenster }), expected);
  });
}

for (const [situation, hermesNummer, privateNumber, handyFenster, expected] of [
  ["Noch nichts verbunden", HERMES, null, null, "abgelaufen"],
  ["Beim Ändern", HERMES, STORED, null, "abgelaufen"],
  ["Hermes wartet schon wieder auf einen Anruf", HERMES, null, WAITING, "wartet"],
  ["Im neuen Fenster war der Anrufer unterdrückt", HERMES, null, HIDDEN, "unterdrueckt"],
  ["Im neuen Fenster hat Hermes eine Nummer gesehen", HERMES, STORED, SEEN, "gesehen"],
  ["Ohne Hermes-Nummer und ohne Handy", "", null, null, "nicht_verbunden"],
  ["Ohne Hermes-Nummer, Handy verbunden", "", STORED, null, "verbunden"],
]) {
  test(`Fenster „Dein Handy“, nachdem die zehn Minuten um sind: ${situation} → ${expected}`, () => {
    assert.equal(handyAnsicht({ hermesNummer, privateNumber, handyFenster, abgelaufen: true }), expected);
  });
}
