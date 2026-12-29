import assert from "node:assert/strict";
import { test } from "node:test";

import { DIENSTE, JETZT_MS, leitungsReihen } from "../last/grafana-welt.js";
import { zeige } from "./dashboard-ansicht.js";

const vor = (stunden) => JETZT_MS - stunden * 3_600_000;

const leitungen = (angaben) => leitungsReihen({ dienst: DIENSTE.produktion, ...angaben });
const auslastung = (reihen, zeitraum = "24h") => zeige("Abstand zur Grenze", { umgebung: "Produktion", zeitraum, reihen });

const ACHT_VON_ZEHN_JETZT_ZWEI = {
  belegt: [{ abMs: vor(10), anzahl: 1 }, { abMs: vor(5), anzahl: 8 }, { abMs: vor(4), anzahl: 2 }],
  kapazitaet: [{ abMs: vor(10), anzahl: 10 }],
};

test("„Abstand zur Grenze“ zeigt den Höchststand im Zeitraum: Waren 8 von 10 Leitungen gleichzeitig belegt und sind es jetzt 2, stehen dort 80 %", async () => {
  const zeilen = await auslastung(leitungen({ anbieter: "telnyx", ...ACHT_VON_ZEHN_JETZT_ZWEI }));
  assert.deepEqual(zeilen, [{ Dienst: "telnyx", "Anteil belegt": "80 %", "Höchstens belegt": 8, Kapazität: 10 }]);
  assert.deepEqual(Object.keys(zeilen[0]), ["Dienst", "Anteil belegt", "Höchstens belegt", "Kapazität"], "Spalten von links nach rechts");
});

test("In „Abstand zur Grenze“ steht der höchste Anteil oben, auch wenn bei einem anderen Dienst mehr Leitungen belegt waren", async () => {
  const zeilen = await auslastung([
    ...leitungen({ anbieter: "telnyx", belegt: [{ abMs: vor(10), anzahl: 20 }], kapazitaet: [{ abMs: vor(10), anzahl: 100 }] }),
    ...leitungen({ anbieter: "elevenlabs", belegt: [{ abMs: vor(10), anzahl: 3 }], kapazitaet: [{ abMs: vor(10), anzahl: 6 }] }),
  ]);
  assert.deepEqual(zeilen, [
    { Dienst: "elevenlabs", "Anteil belegt": "50 %", "Höchstens belegt": 3, Kapazität: 6 },
    { Dienst: "telnyx", "Anteil belegt": "20 %", "Höchstens belegt": 20, Kapazität: 100 },
  ]);
});

test("Melden zwei Server denselben Stand von 8 belegten Leitungen, zeigt „Abstand zur Grenze“ 8 und nicht 16", async () => {
  const zeilen = await auslastung([...leitungen({ instanz: "a", ...ACHT_VON_ZEHN_JETZT_ZWEI }), ...leitungen({ instanz: "b", ...ACHT_VON_ZEHN_JETZT_ZWEI })]);
  assert.deepEqual(zeilen, [{ Dienst: "telnyx", "Anteil belegt": "80 %", "Höchstens belegt": 8, Kapazität: 10 }]);
});

test("Wählt der Betreiber die letzten 3 Stunden, zählt in „Abstand zur Grenze“ ein höherer Stand von vor 5 Stunden nicht", async () => {
  const zeilen = await auslastung(leitungen(ACHT_VON_ZEHN_JETZT_ZWEI), "3h");
  assert.deepEqual(zeilen, [{ Dienst: "telnyx", "Anteil belegt": "20 %", "Höchstens belegt": 2, Kapazität: 10 }]);
});

test("War keine Leitung belegt, zeigt „Abstand zur Grenze“ den Dienst mit 0 % und seiner Kapazität", async () => {
  const zeilen = await auslastung(leitungen({ anbieter: "elevenlabs", belegt: [{ abMs: vor(10), anzahl: 0 }], kapazitaet: [{ abMs: vor(10), anzahl: 6 }] }));
  assert.deepEqual(zeilen, [{ Dienst: "elevenlabs", "Anteil belegt": "0 %", "Höchstens belegt": 0, Kapazität: 6 }]);
});

test("Wurde die Kapazität im Zeitraum von 20 auf 10 gesenkt, rechnet „Abstand zur Grenze“ mit den jetzigen 10", async () => {
  const kapazitaet = [{ abMs: vor(10), anzahl: 20 }, { abMs: vor(6), anzahl: 10 }];
  const zeilen = await auslastung(leitungen({ ...ACHT_VON_ZEHN_JETZT_ZWEI, kapazitaet }));
  assert.deepEqual(zeilen, [{ Dienst: "telnyx", "Anteil belegt": "80 %", "Höchstens belegt": 8, Kapazität: 10 }]);
});
