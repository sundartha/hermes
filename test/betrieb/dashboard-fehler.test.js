import assert from "node:assert/strict";
import { test } from "node:test";

import { aufrufReihen, DIENSTE, JETZT_MS, routenReihen } from "../last/grafana-welt.js";
import { zeige } from "./dashboard-ansicht.js";

const MINUTE_MS = 60_000;
const vor = (stunden, minuten = 0) => JETZT_MS - (stunden * 60 + minuten) * MINUTE_MS;
const PRODUKTION = { dienst: DIENSTE.produktion, lebtBisMs: JETZT_MS };

const aufrufe = (anbieter, vorgang, jeErgebnis) =>
  Object.entries(jeErgebnis).flatMap(([ergebnis, anzahl]) => aufrufReihen({ ...PRODUKTION, anbieter, vorgang, ergebnis, aufrufe: [{ umMs: vor(3), anzahl }] }));
const antworten = (aufruf, jeStatusklasse) =>
  Object.entries(jeStatusklasse).flatMap(([statusklasse, anzahl]) => routenReihen({ ...PRODUKTION, aufruf, statusklasse, aufrufe: [{ umMs: vor(3), ms: 50, anzahl }] }));
const jeDienst = (reihen, zeitraum = "24h") => zeige("Fehler je Dienst", { umgebung: "Produktion", zeitraum, reihen });
const jeAdresse = (reihen, zeitraum = "24h") => zeige("Fehler je Adresse", { umgebung: "Produktion", zeitraum, reihen });

test("„Fehler je Dienst“ zählt Fehler, Zeitüberschreitung, Drosselung und Kanalgrenze als fehlgeschlagen und zeigt einen fehlerfreien Dienst mit 0 %", async () => {
  const zeilen = await jeDienst([
    ...aufrufe("stripe", "rechnung-lesen", { ok: 10 }),
    ...aufrufe("telnyx", "anruf-waehlen", { ok: 16, fehler: 1, zeitueberschreitung: 1, 429: 1, kanalgrenze: 1 }),
  ]);
  assert.deepEqual(zeilen, [
    { Dienst: "telnyx", "Anteil fehlgeschlagen": "20 %", Fehlgeschlagen: 4, Aufrufe: 20 },
    { Dienst: "stripe", "Anteil fehlgeschlagen": "0 %", Fehlgeschlagen: 0, Aufrufe: 10 },
  ]);
  assert.deepEqual(Object.keys(zeilen[0]), ["Dienst", "Anteil fehlgeschlagen", "Fehlgeschlagen", "Aufrufe"], "Spalten von links nach rechts");
});

test("In „Fehler je Dienst“ steht der höchste Anteil oben, auch wenn ein anderer Dienst mehr Fehler hat", async () => {
  const zeilen = await jeDienst([
    ...aufrufe("telnyx", "anruf-waehlen", { ok: 97, fehler: 3 }),
    ...aufrufe("brevo", "mail-senden", { ok: 2, fehler: 2 }),
  ]);
  assert.deepEqual(zeilen, [
    { Dienst: "brevo", "Anteil fehlgeschlagen": "50 %", Fehlgeschlagen: 2, Aufrufe: 4 },
    { Dienst: "telnyx", "Anteil fehlgeschlagen": "3 %", Fehlgeschlagen: 3, Aufrufe: 100 },
  ]);
});

test("Scheitert jeder Aufruf eines Dienstes, zeigt „Fehler je Dienst“ 100 %", async () => {
  assert.deepEqual(await jeDienst(aufrufe("telnyx", "anruf-waehlen", { fehler: 3 })), [{ Dienst: "telnyx", "Anteil fehlgeschlagen": "100 %", Fehlgeschlagen: 3, Aufrufe: 3 }]);
});

test("Das laufende Abfragen und das Beenden von Gesprächen zählen in „Fehler je Dienst“ nicht mit: 2 von 10 gescheiterten Anrufaufträgen bei ElevenLabs sind 20 %", async () => {
  const zeilen = await jeDienst([
    ...aufrufe("elevenlabs", "anruf-beauftragen", { ok: 8, fehler: 2 }),
    ...aufrufe("elevenlabs", "gespraech-abfragen", { ok: 990, fehler: 60 }),
    ...aufrufe("elevenlabs", "gespraech-beenden", { fehler: 5 }),
  ]);
  assert.deepEqual(zeilen, [{ Dienst: "elevenlabs", "Anteil fehlgeschlagen": "20 %", Fehlgeschlagen: 2, Aufrufe: 10 }]);
});

test("„Fehler je Adresse“ zeigt nur Adressen mit 5xx-Antworten: 2 von 50 sind 4 %, Adressen mit 2xx, 4xx und 429 fehlen", async () => {
  const zeilen = await jeAdresse([
    ...antworten("GET /api/calls", { "2xx": 40, "4xx": 5, 429: 3, "5xx": 2 }),
    ...antworten("GET /healthz", { "2xx": 30 }),
    ...antworten("GET /api/konto", { "4xx": 20 }),
    ...antworten("POST /api/anmelden", { 429: 10 }),
  ]);
  assert.deepEqual(zeilen, [{ Adresse: "/api/calls", "Anteil 5xx": "4 %", "Antworten 5xx": 2, Antworten: 50 }]);
  assert.deepEqual(Object.keys(zeilen[0]), ["Adresse", "Anteil 5xx", "Antworten 5xx", "Antworten"], "Spalten von links nach rechts");
});

test("GET und POST derselben Adresse stehen in „Fehler je Adresse“ in einer Zeile", async () => {
  const zeilen = await jeAdresse([
    ...antworten("GET /api/calls", { "2xx": 15, "5xx": 1 }),
    ...antworten("POST /api/calls", { "2xx": 3, "5xx": 1 }),
  ]);
  assert.deepEqual(zeilen, [{ Adresse: "/api/calls", "Anteil 5xx": "10 %", "Antworten 5xx": 2, Antworten: 20 }]);
});

test("Liefert /mcp 5xx, steht es in „Fehler je Adresse“, und der höchste Anteil steht oben, auch wenn eine andere Adresse mehr Fehler hat", async () => {
  const zeilen = await jeAdresse([
    ...antworten("GET /api/calls", { "2xx": 97, "5xx": 3 }),
    ...antworten("POST /mcp", { "2xx": 3, "5xx": 1 }),
  ]);
  assert.deepEqual(zeilen, [
    { Adresse: "/mcp", "Anteil 5xx": "25 %", "Antworten 5xx": 1, Antworten: 4 },
    { Adresse: "/api/calls", "Anteil 5xx": "3 %", "Antworten 5xx": 3, Antworten: 100 },
  ]);
});

const telnyx = (ergebnis, verlauf) => aufrufReihen({ ...PRODUKTION, anbieter: "telnyx", vorgang: "anruf-waehlen", ergebnis, ...verlauf });
const anrufliste = (statusklasse, { aufrufe: anfragen, ...verlauf }) =>
  routenReihen({ ...PRODUKTION, aufruf: "GET /api/calls", statusklasse, aufrufe: anfragen.map((anfrage) => ({ ...anfrage, ms: 50 })), ...verlauf });

const TABELLEN = [
  {
    titel: "Fehler je Dienst",
    zeigeFehler: jeDienst,
    gelungen: (verlauf) => telnyx("ok", verlauf),
    gescheitert: (verlauf) => telnyx("fehler", verlauf),
    zweiVonAcht: { Dienst: "telnyx", "Anteil fehlgeschlagen": "25 %", Fehlgeschlagen: 2, Aufrufe: 8 },
  },
  {
    titel: "Fehler je Adresse",
    zeigeFehler: jeAdresse,
    gelungen: (verlauf) => anrufliste("2xx", verlauf),
    gescheitert: (verlauf) => anrufliste("5xx", verlauf),
    zweiVonAcht: { Adresse: "/api/calls", "Anteil 5xx": "25 %", "Antworten 5xx": 2, Antworten: 8 },
  },
];

for (const { titel, zeigeFehler, gelungen, gescheitert, zweiVonAcht } of TABELLEN) {
  test(`Ein Fehler vor und einer nach einem Neustart zählen in „${titel}“ beide`, async () => {
    const zeilen = await zeigeFehler([
      ...gelungen({ aufrufe: [{ umMs: vor(4), anzahl: 3 }], lebtBisMs: vor(2, 30) }),
      ...gescheitert({ aufrufe: [{ umMs: vor(3), anzahl: 1 }], lebtBisMs: vor(2, 30) }),
      ...gelungen({ aufrufe: [{ umMs: vor(2), anzahl: 3 }], instanz: "b" }),
      ...gescheitert({ aufrufe: [{ umMs: vor(1), anzahl: 1 }], instanz: "b" }),
    ]);
    assert.deepEqual(zeilen, [zweiVonAcht]);
  });

  test(`Sendet Hermes über den Beginn des Zeitraums 70 Minuten keine Messwerte, zählt „${titel}“ ältere Fehler nicht mit`, async () => {
    const sendepause = { vonMs: vor(25, 5), bisMs: vor(23, 55) };
    const zeilen = await zeigeFehler([
      ...gelungen({ aufrufe: [{ umMs: vor(30), anzahl: 100 }, { umMs: vor(2), anzahl: 6 }], sendepause }),
      ...gescheitert({ aufrufe: [{ umMs: vor(30), anzahl: 50 }, { umMs: vor(2), anzahl: 2 }], sendepause }),
    ]);
    assert.deepEqual(zeilen, [zweiVonAcht]);
  });

  test(`Wählt der Betreiber die letzten 3 Stunden, zählt „${titel}“ nur deren Fehler`, async () => {
    const zeilen = await zeigeFehler(
      [
        ...gelungen({ aufrufe: [{ umMs: vor(5), anzahl: 100 }, { umMs: vor(2), anzahl: 6 }] }),
        ...gescheitert({ aufrufe: [{ umMs: vor(5), anzahl: 50 }, { umMs: vor(2), anzahl: 2 }] }),
      ],
      "3h",
    );
    assert.deepEqual(zeilen, [zweiVonAcht]);
  });

  test(`Geschah im Zeitraum nichts, ist „${titel}“ trotz 50 älterer Fehler leer`, async () => {
    const reihen = [...gelungen({ aufrufe: [{ umMs: vor(30), anzahl: 100 }] }), ...gescheitert({ aufrufe: [{ umMs: vor(30), anzahl: 50 }] })];
    assert.deepEqual(await zeigeFehler(reihen), []);
  });
}

test("Liegen die 5xx-Antworten einer Adresse vor dem Zeitraum, fehlt sie in „Fehler je Adresse“, obwohl sie weiter erfolgreich antwortet", async () => {
  const zeilen = await jeAdresse([...anrufliste("2xx", { aufrufe: [{ umMs: vor(2), anzahl: 6 }] }), ...anrufliste("5xx", { aufrufe: [{ umMs: vor(30), anzahl: 50 }] })]);
  assert.deepEqual(zeilen, []);
});
