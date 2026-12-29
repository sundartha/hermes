import assert from "node:assert/strict";
import { test } from "node:test";

import { DIENSTE, JETZT_MS, werkzeugReihen } from "../last/grafana-welt.js";
import { zeige } from "./dashboard-ansicht.js";

const MINUTE_MS = 60_000;
const vor = (stunden, minuten = 0) => JETZT_MS - (stunden * 60 + minuten) * MINUTE_MS;

const nutzung = (werkzeug, assistent, verlauf) => werkzeugReihen({ dienst: DIENSTE.produktion, lebtBisMs: JETZT_MS, werkzeug, assistent, ...verlauf });
const benutzt = (reihen, zeitraum = "24h") => zeige("Benutzte Werkzeuge", { umgebung: "Produktion", zeitraum, reihen });

test("„Benutzte Werkzeuge“ zählt je Werkzeug und Assistent gelungene und gescheiterte Aufrufe zusammen, das meistbenutzte oben", async () => {
  const zeilen = await benutzt([
    ...nutzung("list_calls", "andere", { aufrufe: [{ umMs: vor(3), anzahl: 2 }] }),
    ...nutzung("place_call", "chatgpt", { aufrufe: [{ umMs: vor(3), anzahl: 4 }] }),
    ...nutzung("place_call", "chatgpt", { aufrufe: [{ umMs: vor(2), anzahl: 1 }], ergebnis: "fehler" }),
  ]);
  assert.deepEqual(zeilen, [
    { Werkzeug: "place_call", Assistent: "chatgpt", Aufrufe: 5 },
    { Werkzeug: "list_calls", Assistent: "andere", Aufrufe: 2 },
  ]);
  assert.deepEqual(Object.keys(zeilen[0]), ["Werkzeug", "Assistent", "Aufrufe"], "Spalten von links nach rechts");
});

test("Benutzen zwei Assistenten dasselbe Werkzeug, steht es in „Benutzte Werkzeuge“ in zwei Zeilen", async () => {
  const zeilen = await benutzt([
    ...nutzung("place_call", "chatgpt", { aufrufe: [{ umMs: vor(3), anzahl: 1 }] }),
    ...nutzung("place_call", "andere", { aufrufe: [{ umMs: vor(3), anzahl: 3 }] }),
  ]);
  assert.deepEqual(zeilen, [
    { Werkzeug: "place_call", Assistent: "andere", Aufrufe: 3 },
    { Werkzeug: "place_call", Assistent: "chatgpt", Aufrufe: 1 },
  ]);
});

test("Ein Aufruf vor und einer nach einem Neustart zählen in „Benutzte Werkzeuge“ beide", async () => {
  const zeilen = await benutzt([
    ...nutzung("place_call", "chatgpt", { aufrufe: [{ umMs: vor(3), anzahl: 1 }], lebtBisMs: vor(2, 30) }),
    ...nutzung("place_call", "chatgpt", { aufrufe: [{ umMs: vor(2), anzahl: 1 }], instanz: "b" }),
  ]);
  assert.deepEqual(zeilen, [{ Werkzeug: "place_call", Assistent: "chatgpt", Aufrufe: 2 }]);
});

test("Sendet Hermes über den Beginn des Zeitraums 70 Minuten keine Messwerte, zählt „Benutzte Werkzeuge“ ältere Aufrufe nicht mit", async () => {
  const sendepause = { vonMs: vor(25, 5), bisMs: vor(23, 55) };
  const zeilen = await benutzt(nutzung("place_call", "chatgpt", { aufrufe: [{ umMs: vor(30), anzahl: 100 }, { umMs: vor(2), anzahl: 6 }], sendepause }));
  assert.deepEqual(zeilen, [{ Werkzeug: "place_call", Assistent: "chatgpt", Aufrufe: 6 }]);
});

test("Wählt der Betreiber die letzten 3 Stunden, zeigt „Benutzte Werkzeuge“ nur, was darin benutzt wurde", async () => {
  const zeilen = await benutzt(
    [
      ...nutzung("place_call", "chatgpt", { aufrufe: [{ umMs: vor(5), anzahl: 4 }, { umMs: vor(2), anzahl: 2 }] }),
      ...nutzung("list_calls", "chatgpt", { aufrufe: [{ umMs: vor(5), anzahl: 7 }] }),
    ],
    "3h",
  );
  assert.deepEqual(zeilen, [{ Werkzeug: "place_call", Assistent: "chatgpt", Aufrufe: 2 }]);
});
