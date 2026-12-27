import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { neueSprechfolge } from "../src/scripts/geschichte/sprechfolge.js";

const story = JSON.parse(readFileSync(new URL("../src/lib/geschichte/ablauf.json", import.meta.url), "utf8"));
const RECORDINGS = new URL("../public/assets/geschichte-ton/", import.meta.url);
const EVERY_LINE = ["a1", "a2", "a3", "b1", "b2", "b3", "c1", "c2", "c3", "c4", "c5", "d1", "d2", "d3", "d4"];

const SECOND_TEXT_AT = 0.35;
const WHILE_TWO_BUBBLES_ARE_OPEN = 0.27;
const BEDROOM = { id: "a", texte: ["tag.a1"], ab: [0], da: 0.2, weg: 0.3 };
const ANSWER = { id: "b", texte: ["tag.a2", "tag.a3"], ab: [0, SECOND_TEXT_AT], da: 0.25, weg: 0.4 };
const TAVERN = { id: "c", texte: ["tag.b1"], ab: [0], da: 0.6, weg: 0.7 };
const order = neueSprechfolge({ blasen: [BEDROOM, ANSWER, TAVERN], rampe: 0.01 });

describe("Geschichte: Welche Sätze man beim Scrollen hört", () => {
  for (const { name, from, to, heard } of [
    { name: "Geht eine Sprechblase auf, hört man ihren Satz", from: 0.1, to: 0.21, heard: ["a1"] },
    { name: "Wechselt der Text in der Blase, hört man den neuen Satz", from: 0.34, to: 0.36, heard: ["a3"] },
    { name: "Wer schnell durch eine Szene scrollt, hört ihre Sätze der Reihe nach", from: 0.1, to: 0.38, heard: ["a1", "a2", "a3"] },
    { name: "Wer eine Szene überspringt, hört nur die Szene, in der er ankommt", from: 0.1, to: 0.65, heard: ["b1"] },
    { name: "Zwischen zwei Szenen ist es still", from: 0.1, to: 0.5, heard: [] },
    { name: "Bleibt man stehen, wiederholt sich kein Satz", from: 0.21, to: 0.21, heard: [] },
    { name: "Beim Zurückscrollen läuft das Gespräch nicht rückwärts", from: 0.38, to: 0.21, heard: [] },
  ]) {
    test(name, () => assert.deepEqual(order.neuAufgegangen(from, to), heard));
  }

  for (const { name, clip, at, stays } of [
    { name: "Ein Satz darf ausreden, solange man in seiner Szene ist, auch wenn seine Blase schon zu ist", clip: "a1", at: 0.38, stays: true },
    { name: "Verlässt man die Szene, bricht der Satz ab", clip: "a3", at: 0.5, stays: false },
    { name: "Scrollt man vor den Satz zurück, bricht er ab", clip: "a2", at: 0.21, stays: false },
  ]) {
    test(name, () => assert.equal(order.passtNoch(clip, at), stays));
  }

  test("Wer den Ton mitten in der Szene anschaltet, hört, was gerade zu lesen ist", () => {
    assert.deepEqual(order.geradeZuLesen(WHILE_TWO_BUBBLES_ARE_OPEN), ["a1", "a2"]);
  });

  test("Jeder Satz der Geschichte hat eine Aufnahme auf Deutsch und auf Englisch", () => {
    assert.deepEqual(neueSprechfolge(story).alle, EVERY_LINE);
    const missing = ["de", "en"].flatMap((lang) => EVERY_LINE.map((line) => `${lang}-${line}.mp3`)).filter((file) => !existsSync(new URL(file, RECORDINGS)));
    assert.deepEqual(missing, []);
  });
});
