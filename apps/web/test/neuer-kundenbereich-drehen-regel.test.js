import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { istGedreht, naechsterZurMitte } from "../src/scripts/kundenbereich/drehen.js";

describe("Kundenbereich: Welcher Teil der Seite steht in der Mitte des Fensters?", () => {
  for (const { name, boxes, middle, index } of [
    { name: "Der Teil, der die Mitte enthält", boxes: [{ top: 0, bottom: 100 }, { top: 100, bottom: 300 }], middle: 200, index: 1 },
    { name: "Stehen Anrufe und Karte nebeneinander in der Mitte, die Karte, weil sie später kommt", boxes: [{ top: 0, bottom: 400 }, { top: 100, bottom: 300 }], middle: 200, index: 1 },
    { name: "Liegt die Mitte in einer Lücke, der Teil, dessen Rand näher ist", boxes: [{ top: 0, bottom: 180 }, { top: 260, bottom: 400 }], middle: 200, index: 0 },
    { name: "Ein Teil in der Mitte geht vor einem späteren, der weiter unten steht", boxes: [{ top: 0, bottom: 400 }, { top: 500, bottom: 600 }], middle: 200, index: 0 },
  ]) {
    test(name, () => assert.equal(naechsterZurMitte(boxes, middle), index));
  }
});

describe("Kundenbereich: Wurde das Gerät gedreht oder nur das Fenster anders groß?", () => {
  for (const { name, before, after, turned } of [
    { name: "iPad von quer nach hochkant: gedreht", before: { width: 1180, height: 746 }, after: { width: 820, height: 1106 }, turned: true },
    { name: "iPad von hochkant nach quer: gedreht", before: { width: 820, height: 1106 }, after: { width: 1180, height: 746 }, turned: true },
    { name: "iPhone von hochkant nach quer: gedreht", before: { width: 402, height: 714 }, after: { width: 874, height: 292 }, turned: true },
    { name: "Nur niedriger, auch wenn das Fenster dadurch breiter als hoch ist: nicht gedreht", before: { width: 820, height: 1106 }, after: { width: 820, height: 790 }, turned: false },
    { name: "Safari blendet seine Leisten aus, das Fenster wird höher: nicht gedreht", before: { width: 402, height: 714 }, after: { width: 402, height: 780 }, turned: false },
    { name: "Fenster am Rechner schmaler gezogen: nicht gedreht", before: { width: 1100, height: 700 }, after: { width: 1060, height: 700 }, turned: false },
  ]) {
    test(name, () => assert.equal(istGedreht(before, after), turned));
  }
});
