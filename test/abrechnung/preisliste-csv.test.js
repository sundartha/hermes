import assert from "node:assert/strict";
import { test } from "node:test";

const KOPF = "ISO,Country,Origination Prefixes,Destination Prefixes,Description,Interval 1,Interval N,Rate,Price Per Call,Exact Match";
const ZEILEN = [
  "IT,Italy,,393,Italy - Mobile,60,60,0.2501,,",
  'IT,Italy,"30,49,4420",393,Italy - Mobile (EEA),60,60,0.0301,,NO',
  "DE,Germany,local,49,Germany,60,60,0.0100,,NO",
  'AT,Österreich,,43720,"Österreich, Dienst ""720""",60,60,0.1250,,YES',
];
const DATEI = [KOPF, ...ZEILEN, ""].join("\n");
const PREISZEILEN = [
  { land: "IT", zielvorwahl: "393", herkunft: [], mikroUsd: 250_100, genau: false, beschreibung: "Italy - Mobile" },
  { land: "IT", zielvorwahl: "393", herkunft: ["30", "49", "4420"], mikroUsd: 30_100, genau: false, beschreibung: "Italy - Mobile (EEA)" },
  { land: "DE", zielvorwahl: "49", herkunft: ["local"], mikroUsd: 10_000, genau: false, beschreibung: "Germany" },
  { land: "AT", zielvorwahl: "43720", herkunft: [], mikroUsd: 125_000, genau: true, beschreibung: 'Österreich, Dienst "720"' },
];

const ANDERE_SPALTENFOLGE = [
  "Rate,Exact Match,Destination Prefixes,Country,ISO,Price Per Call,Interval N,Interval 1,Description,Origination Prefixes",
  "0.2501,,393,Italy,IT,,60,60,Italy - Mobile,",
  '0.0301,NO,393,Italy,IT,,60,60,Italy - Mobile (EEA),"30,49,4420"',
  "0.0100,NO,49,Germany,DE,,60,60,Germany,local",
  '0.1250,YES,43720,Österreich,AT,,60,60,"Österreich, Dienst ""720""",',
  "",
].join("\n");

const LEERRAUM_UM_DIE_WERTE = [
  KOPF,
  " IT ,Italy, , 393 ,Italy - Mobile,60,60, 0.2501 , , ",
  'IT,Italy," 30,49,4420 ",393,Italy - Mobile (EEA),60,60,0.0301,, NO ',
  "DE,Germany, local ,49,Germany,60,60,0.0100,,NO",
  'AT,Österreich,,43720,"Österreich, Dienst ""720""",60,60,0.1250,,YES ',
  "",
].join("\n");

const alsBytes = (text) => new TextEncoder().encode(text);

function geteiltBei(text, stelle) {
  const bytes = alsBytes(text);
  return [bytes.subarray(0, stelle), bytes.subarray(stelle)];
}

const byteStelle = (text, gesucht) => alsBytes(text.slice(0, text.indexOf(gesucht))).length;

async function lies(stuecke) {
  const { lesePreisliste } = await import("../../src/billing/preisliste-csv.ts");
  return Array.fromAsync(lesePreisliste(ReadableStream.from(stuecke)));
}

const FORMEN = [
  ["in einem Stück", [alsBytes(DATEI)]],
  ["mit Zeilenenden aus Windows", [alsBytes(DATEI.replaceAll("\n", "\r\n"))]],
  ["mit einem BOM am Anfang", [alsBytes(`\uFEFF${DATEI}`)]],
  ["ohne Zeilenende nach der letzten Zeile", [alsBytes(DATEI.trimEnd())]],
  ["getrennt mitten in einer Vorwahl", geteiltBei(DATEI, byteStelle(DATEI, "4420") + 2)],
  ["getrennt mitten in einem Umlaut", geteiltBei(DATEI, byteStelle(DATEI, "Österreich") + 1)],
  [
    "mit einem BOM am Anfang und jedem Byte als eigenem Stück",
    Array.from(alsBytes(`\uFEFF${DATEI.replaceAll("\n", "\r\n")}`), (byte) => Uint8Array.of(byte)),
  ],
  ["mit anderer Reihenfolge der Spalten", [alsBytes(ANDERE_SPALTENFOLGE)]],
  ["mit Semikolon zwischen den Vorwahlen", [alsBytes(DATEI.replace("30,49,4420", "30;49;4420"))]],
  ["mit Leerraum zwischen den Vorwahlen", [alsBytes(DATEI.replace("30,49,4420", "30, 49 4420"))]],
  ["mit Leerraum um die Werte", [alsBytes(LEERRAUM_UM_DIE_WERTE)]],
];

for (const [form, stuecke] of FORMEN) {
  test(`Kommt die Telnyx-Preisliste ${form}, liest Hermes daraus dieselben Preise`, async () => {
    assert.deepEqual(await lies(stuecke), PREISZEILEN);
  });
}

const PREISE = [
  { rate: "0.2501", jeAnruf: "", mikroUsd: 250_100 },
  { rate: "0.0100", jeAnruf: "3.8027", mikroUsd: 3_812_700 },
  { rate: "13.9200", jeAnruf: "0", mikroUsd: 13_920_000 },
  { rate: "0", jeAnruf: "", mikroUsd: 0 },
];

for (const { rate, jeAnruf, mikroUsd } of PREISE) {
  test(`Rate ${rate} und Price Per Call „${jeAnruf}“ ergeben ${mikroUsd} Mikro-US-Dollar je Minute`, async () => {
    const [zeile] = await lies([alsBytes(`${KOPF}\nCU,Cuba,,53,Cuba,60,60,${rate},${jeAnruf},NO\n`)]);
    assert.equal(zeile.mikroUsd, mikroUsd);
  });
}

const abgewiesen = (text, grund) => assert.rejects(lies([alsBytes(text)]), { message: grund });

test("Eine leere Preisliste weist Hermes ab", () => abgewiesen("", /leer|keine/i));

test("Eine Preisliste nur mit der Kopfzeile weist Hermes ab", () => abgewiesen(`${KOPF}\n`, /leer|keine/i));

for (const spalte of ["ISO", "Origination Prefixes", "Destination Prefixes", "Description", "Rate", "Price Per Call", "Exact Match"]) {
  test(`Fehlt in der Preisliste die Spalte ${spalte}, weist Hermes sie ab und nennt die Spalte`, () =>
    abgewiesen(DATEI.replace(spalte, "Umbenannt"), new RegExp(spalte)));
}

test("Fehlt in der Kopfzeile ein schließendes Anführungszeichen, weist Hermes die Preisliste ab und nennt Zeile 1", () =>
  abgewiesen(DATEI.replace("ISO,Country", 'ISO,"Country'), /Zeile 1\b/));

const FEHLERHAFTE_DRITTE_ZEILEN = [
  ["ein leerer Preis", "DE,Germany,,49,Germany,60,60,,,NO", "Rate"],
  ["ein Preis, der keine Zahl ist", "DE,Germany,,49,Germany,60,60,abc,,NO", "Rate"],
  ["ein negativer Preis", "DE,Germany,,49,Germany,60,60,-0.0100,,NO", "Rate"],
  ["ein Betrag je Anruf, der keine Zahl ist", "DE,Germany,,49,Germany,60,60,0.0100,abc,NO", "Price Per Call"],
  ["eine leere Zielvorwahl", "DE,Germany,,,Germany,60,60,0.0100,,NO", "Destination Prefixes"],
  ["eine Zielvorwahl mit Bindestrich", "DE,Germany,,49-30,Germany,60,60,0.0100,,NO", "Destination Prefixes"],
  ["ein unbekanntes Trennzeichen zwischen den eigenen Vorwahlen", 'DE,Germany,"30,43|49",49,Germany,60,60,0.0100,,NO', "Origination Prefixes"],
  ["ein unbekanntes Wort statt eigener Vorwahlen", "DE,Germany,national,49,Germany,60,60,0.0100,,NO", "Origination Prefixes"],
  ["ein unbekannter Wert für die genaue Nummer", "DE,Germany,,49,Germany,60,60,0.0100,,MAYBE", "Exact Match"],
  ["eine nach dem Preis abgeschnittene Zeile", "DE,Germany,,49,Germany,60,60,0.0100", "Kopfzeile"],
  ["ein Anführungszeichen ohne Ende im letzten Feld", 'DE,Germany,,49,Germany,60,60,0.0100,,"YES', "Kopfzeile"],
];

for (const [fehler, zeile, stelle] of FEHLERHAFTE_DRITTE_ZEILEN) {
  test(`Steht in der dritten Zeile ${fehler}, weist Hermes die Preisliste ab und nennt Zeile 3 und „${stelle}“`, () =>
    abgewiesen([KOPF, ZEILEN[0], zeile, ""].join("\n"), new RegExp(`Zeile 3\\b.*${stelle}`)));
}

test("Der Grund für eine abgewiesene Preisliste nennt die Zeile, aber keinen Inhalt der Datei", () =>
  abgewiesen(`${KOPF}\nDE,Germany,,49,Festnetz,60,60,einsfünfzig,,NO\n`, /^(?!.*(?:einsfünfzig|Festnetz|Germany)).*Zeile 2\b/));
