import { test } from "node:test";
import assert from "node:assert/strict";
import { aufgabenText, normalizeCallResult } from "../../src/begriffe/call-result.ts";

const HOECHSTENS_SCHRITTE = 8;
const HOECHSTENS_ZEICHEN = 200;
const norm = (parsed) => normalizeCallResult(parsed, {});

test("4996: gueltiger Schritt mit wer, was und bis wann kommt unveraendert an", () => {
  const schritt = { who: "customer", what: "Termin mit Dr. X, bitte in den Kalender eintragen", until: "2026-11-20T10:00" };
  assert.deepEqual(norm({ next_steps: [schritt] }).nextSteps, [schritt]);
});

test("4996: ein Schritt ohne weitere Angaben bleibt in der Karte", () => {
  const schritt = { who: "customer", what: "Unterlagen schicken", until: null };
  assert.deepEqual(norm({ next_steps: [schritt] }).nextSteps, [schritt]);
});

test("4996: nur eine leere Liste heisst keine Schritte, eine fehlende oder unbrauchbare Angabe heisst unbekannt", () => {
  assert.deepEqual(norm({ summary: "ok", next_steps: [] }).nextSteps, []);
  assert.deepEqual(norm({ summary: "ok", next_steps: [], next_step: "Unterlagen schicken" }).nextSteps, []);
  assert.equal(norm({ summary: "ok" }).nextSteps, null);
  assert.equal(norm({ summary: "ok", next_steps: "x" }).nextSteps, null);
  assert.equal(norm({ summary: "ok", next_steps: { a: 1 } }).nextSteps, null);
  assert.equal(norm({ summary: "ok", next_steps: [{ who: "customer" }] }).nextSteps, null);
});

test("4996: ein Text wird getrimmt und bei 200 Zeichen gekappt", () => {
  const [schritt] = norm({ next_steps: [{ who: "customer", what: `  ${"x".repeat(400)}  `, until: null }] }).nextSteps;
  assert.equal(schritt.what, "x".repeat(HOECHSTENS_ZEICHEN));
});

for (const { fall, eingabe, erwartet } of [
  { fall: "ein Emoji genau auf der Grenze wird zum Ersatzzeichen", eingabe: `${"x".repeat(199)}😀`, erwartet: `${"x".repeat(199)}\uFFFD` },
  { fall: "ein Emoji, das genau noch hineinpasst, bleibt", eingabe: `${"x".repeat(198)}😀`, erwartet: `${"x".repeat(198)}😀` },
  { fall: "ein Emoji hinter der Grenze faellt ganz weg", eingabe: `${"x".repeat(200)}😀`, erwartet: "x".repeat(200) },
  { fall: "ein kurzer Text mit Emoji bleibt unveraendert", eingabe: "Torte 🎂 abholen", erwartet: "Torte 🎂 abholen" },
])
  test(`Ein naechster Schritt ist nach dem Kuerzen auf 200 Zeichen gueltiger Text: ${fall}`, () => {
    const { what } = norm({ next_steps: [{ who: "customer", what: eingabe, until: null }] }).nextSteps[0];
    assert.equal(what, erwartet, `erwartet ${erwartet.length} Zeichen mit dem Ende ${JSON.stringify(erwartet.slice(-3))}, gekommen sind ${what.length} mit dem Ende ${JSON.stringify(what.slice(-3))}`);
  });

test("4996: ungueltige Eintraege werden verworfen, die Obergrenze zaehlt nur gueltige", () => {
  const gueltig = Array.from({ length: HOECHSTENS_SCHRITTE + 1 }, (_, i) => ({ who: "customer", what: `s${i}`, until: null }));
  const ungueltig = [null, "text", { who: "customer" }, { who: "customer", what: "   ", until: null }, { who: "customer", what: 5, until: null }];
  assert.deepEqual(norm({ next_steps: [...ungueltig, ...gueltig] }).nextSteps, gueltig.slice(0, HOECHSTENS_SCHRITTE));
});

test("4996: assistant, customer und counterparty bleiben, alles andere bei wer wird null", () => {
  const werAus = (who) => norm({ next_steps: [{ who, what: "t", until: null }] }).nextSteps[0].who;
  for (const who of ["assistant", "customer", "counterparty"]) assert.equal(werAus(who), who);
  for (const who of ["owner", "Assistant", "", 3, null, undefined]) assert.equal(werAus(who), null, String(who));
});

const zeitpunkte = [
  ["2026-11-20", "2026-11-20"],
  ["2026-11-20T10:00", "2026-11-20T10:00"],
  ["2026-11-20T10:00:30", "2026-11-20T10:00:30"],
  ["2026-11-20T10:00:00Z", "2026-11-20T10:00:00Z"],
  ["2026-11-20T10:00:00+01:00", "2026-11-20T10:00:00+01:00"],
  ["  2026-11-20  ", "2026-11-20"],
  ["20.11. 10:00", null],
  ["morgen", null],
  ["2026-13-40", null],
  ["2026-02-30", null],
  ["2026-11-20T25:00", null],
  ["2026-11-20 10:00", null],
  ["2026-02-28", "2026-02-28"],
  ["2026-02-29", null],
  ["2024-02-29", "2024-02-29"],
  ["2026-04-30", "2026-04-30"],
  ["2026-04-31", null],
  ["2026-01-31", "2026-01-31"],
  ["2026-12-31", "2026-12-31"],
  ["2026-01-01", "2026-01-01"],
  ["2026-00-10", null],
  ["2026-13-10", null],
  ["2026-11-00", null],
  ["2026-11-32", null],
  ["2026-11-20T00:00", "2026-11-20T00:00"],
  ["2026-11-20T23:59:59", "2026-11-20T23:59:59"],
  ["2026-11-20T24:00", null],
  ["2026-11-20T10:60", null],
  ["2026-11-20T10:00:60", null],
  ["2026-11-20T10:00+23:59", "2026-11-20T10:00+23:59"],
  ["2026-11-20T10:00+24:00", null],
  ["2026-11-20T10:00-01:60", null],
  ["2026-11-20T10:00:00-05:00", "2026-11-20T10:00:00-05:00"],
  ["2026-11-20T10", null],
  ["2026-11-20T", null],
  ["x2026-11-20", null],
  ["2026-11-20x", null],
  ["", null],
  [null, null],
  [undefined, null],
  [20261120, null],
];

for (const [eingabe, erwartet] of zeitpunkte) {
  test(`4996: Zeitpunkt ${JSON.stringify(eingabe)} -> ${JSON.stringify(erwartet)}`, () => {
    const card = norm({ next_steps: [{ who: "customer", what: "t", until: eingabe }] });
    assert.equal(card.nextSteps[0].until, erwartet);
  });
}

for (const { angabe, until, erwartet } of [
  { angabe: "ohne Frist", until: null, erwartet: "Papiere abgeben." },
  { angabe: "mit einem Tag", until: "2026-03-06", erwartet: "Papiere abgeben. (2026-03-06)" },
  { angabe: "mit Tag und Uhrzeit", until: "2026-03-10T14:30", erwartet: "Papiere abgeben. (2026-03-10 14:30)" },
])
  test(`Die Aufgabe zu einem naechsten Schritt ${angabe} lautet „${erwartet}“`, () => {
    assert.equal(aufgabenText({ what: "Papiere abgeben.", until }), erwartet);
  });
