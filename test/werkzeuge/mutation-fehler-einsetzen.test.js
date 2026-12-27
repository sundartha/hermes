import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";

import * as mutationFehler from "../../tools/mutation-fehler.mjs";

function position(text, offset) {
  const zeilen = text.slice(0, offset).split("\n");
  return { line: zeilen.length, column: zeilen.at(-1).length + 1 };
}

function fehlerAn(text, stelle, { art, ersatz }) {
  const anfang = text.indexOf(stelle);
  return { id: "0", mutatorName: art, replacement: ersatz, location: { start: position(text, anfang), end: position(text, anfang + stelle.length) } };
}

for (const { fall, text, stelle, art, ersatz, erwartet } of [
  { fall: "ein Rechenzeichen wird getauscht, der Rest bleibt zeichengleich", text: "return wert + 1; // plus", stelle: "wert + 1", art: "ArithmeticOperator", ersatz: "wert - 1", erwartet: "return wert - 1; // plus" },
  { fall: "ein Oder vor einem Und bleibt durch Klammern zusammen", text: "a && b && c", stelle: "a && b", art: "LogicalOperator", ersatz: "a || b", erwartet: "(a || b) && c" },
  { fall: "ein Und vor ?? bleibt durch Klammern gültiger Code", text: "x ?? y ?? z", stelle: "x ?? y", art: "LogicalOperator", ersatz: "x && y", erwartet: "(x && y) ?? z" },
  { fall: "fällt eine Verneinung weg, bleibt ihr Inhalt zusammen", text: "x && !(a || b)", stelle: "!(a || b)", art: "BooleanLiteral", ersatz: "a || b", erwartet: "x && (a || b)" },
  { fall: "fällt ein Methodenaufruf weg, bleibt sein Objekt zusammen", text: '(p ?? "").trim()', stelle: '(p ?? "").trim()', art: "MethodExpression", ersatz: 'p ?? ""', erwartet: '(p ?? "")' },
  { fall: "ein geänderter Methodenaufruf mitten in einer ?.-Kette überspringt bei undefined weiter den Rest der Kette", text: "name?.toLowerCase().trim()", stelle: "name?.toLowerCase()", art: "MethodExpression", ersatz: "name?.toUpperCase()", erwartet: "name?.toUpperCase().trim()" },
  { fall: "fällt ein Bitzeichen ~ weg, bleibt sein Inhalt zusammen", text: "~(x | y) & z", stelle: "~(x | y)", art: "UnaryOperator", ersatz: "x | y", erwartet: "(x | y) & z" },
  { fall: "ein geleerter Funktionsrumpf bekommt keine Klammern", text: "function f() { return 1; }", stelle: "{ return 1; }", art: "BlockStatement", ersatz: "{}", erwartet: "function f() {}" },
  { fall: "ein geleerter case-Zweig bekommt keine Klammern", text: 'case "a": return 1;', stelle: 'case "a": return 1;', art: "ConditionalExpression", ersatz: 'case "a":', erwartet: 'case "a":' },
  { fall: "ein entferntes ?. lässt den Aufruf dahinter stehen", text: "k?.l?.find(g)", stelle: "k?.l?.find", art: "OptionalChaining", ersatz: "k?.l.find", erwartet: "k?.l.find(g)" },
  { fall: "$& im Ersatztext bleibt wörtlich stehen", text: 'f("alt")', stelle: '"alt"', art: "StringLiteral", ersatz: '"$&"', erwartet: 'f("$&")' },
  { fall: "eine Stelle über mehrere Zeilen wird ganz ersetzt", text: "vorher();\nif (a) {\n  b();\n}\nnachher();", stelle: "{\n  b();\n}", art: "BlockStatement", ersatz: "{}", erwartet: "vorher();\nif (a) {}\nnachher();" },
  { fall: "Zeilenenden \\r\\n verschieben die Stelle nicht", text: "eins();\r\nzwei();\r\nreturn wert + 1;\r\n", stelle: "wert + 1", art: "ArithmeticOperator", ersatz: "wert - 1", erwartet: "eins();\r\nzwei();\r\nreturn wert - 1;\r\n" },
]) {
  test(`Fehler einsetzen: ${fall}`, () => {
    assert.equal(mutationFehler.fehlerEinsetzen(text, fehlerAn(text, stelle, { art, ersatz })), erwartet);
  });
}

for (const { fall, text, werte, stelle, art, ersatz, erwartet } of [
  { fall: "ein Oder statt Und in einer Bedingung, die auf einen Zeilenkommentar endet", text: 'if (\n  a &&\n  b // Grund\n) "ja"; else "nein";', werte: { a: true, b: false }, stelle: "a &&\n  b", art: "LogicalOperator", ersatz: "a || b // Grund", erwartet: "ja" },
  { fall: "ein weggefallenes trim() nach Klammern und Zeilenkommentar", text: "(a ?? b) // Grund\n  .trim()\n  .length", werte: { a: " ab " }, stelle: "(a ?? b) // Grund\n  .trim()", art: "MethodExpression", ersatz: "a ?? b // Grund", erwartet: 4 },
  { fall: "ein weggefallenes trim() nach einem Zeilenkommentar, hinter dem in derselben Zeile .length steht", text: "name // Grund\n  .trim().length", werte: { name: " ab " }, stelle: "name // Grund\n  .trim()", art: "MethodExpression", ersatz: "name // Grund", erwartet: 4 },
  { fall: "ein Plus statt Minus direkt hinter einem Pluszeichen", text: "`${n}`+-k", werte: { n: "Nr", k: 2 }, stelle: "-k", art: "UnaryOperator", ersatz: "+k", erwartet: "Nr2" },
]) {
  test(`Der Code mit eingesetztem Fehler läuft und rechnet mit genau diesem Fehler: ${fall}`, () => {
    assert.equal(vm.runInNewContext(mutationFehler.fehlerEinsetzen(text, fehlerAn(text, stelle, { art, ersatz })), { ...werte }), erwartet);
  });
}

const RUMPF = ["export function drei() {", "  melde(", '    "rumpf-merkmal",', "  );", "} // Ende", "danach();"].join("\n");

for (const { fall, stelle, erwartet } of [
  { fall: "bei einem Fehler in einer Zeile genau diese Zeile", stelle: '"rumpf-merkmal"', erwartet: '    "rumpf-merkmal",' },
  { fall: "bei einem geleerten Rumpf alle seine Zeilen", stelle: '{\n  melde(\n    "rumpf-merkmal",\n  );\n}', erwartet: 'export function drei() {\n  melde(\n    "rumpf-merkmal",\n  );\n} // Ende' },
  { fall: "bei einem Fehler in der letzten Zeile ohne Umbruch am Ende genau diese Zeile", stelle: "danach()", erwartet: "danach();" },
]) {
  test(`Die Auswahl der Tests richtet sich nach den Originalzeilen des Fehlers: ${fall}`, () => {
    assert.equal(mutationFehler.merkmalsText(RUMPF, fehlerAn(RUMPF, stelle, { art: "BlockStatement", ersatz: "{}" })), erwartet);
  });
}
