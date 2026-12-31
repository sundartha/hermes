import assert from "node:assert/strict";
import { test } from "node:test";

import { takeOpeningAnswerOrWaitImZustand } from "../../src/store/eingang.js";

const ANRUF = "call_10122_tabelle";
const VOR_DEM_GESPRAECH_GEFRAGT = "2026-01-01T09:58:00.000Z";
const VOR_DEM_GESPRAECH_BEANTWORTET = "2026-01-01T09:59:00.000Z";
const GESPRAECHSBEGINN = "2026-01-01T10:00:00.000Z";
const IM_GESPRAECH = "2026-01-01T10:01:00.000Z";

const offen = { id: "c0", questions: ["Welcher Tag passt?"], status: "open", askedAt: VOR_DEM_GESPRAECH_GEFRAGT, answeredAt: null, answeredFacts: 0 };
const beantwortet = { ...offen, status: "answered", answeredAt: IM_GESPRAECH, answeredFacts: 1, answeredFactsFrom: 1 };
const zweiteOffen = { ...offen, id: "c1", questions: ["Welche Uhrzeit passt?"] };

const NEUE_FRAGE_STELLEN = { facts: [], questions: [], waitFor: null };
const ANTWORT_LIEFERN = { facts: ["Donnerstag passt."], questions: ["Welcher Tag passt?"], waitFor: null };
const AUF_C0_WARTEN = { facts: [], questions: ["Welcher Tag passt?"], waitFor: "c0" };
const AUF_C1_WARTEN = { facts: [], questions: ["Welche Uhrzeit passt?"], waitFor: "c1" };

const FAELLE = [
  {
    name: "Auf eine offene Frage vom Klingeln wird genau einmal gewartet",
    consults: [offen],
    ersterAbruf: AUF_C0_WARTEN,
    zweiterAbruf: NEUE_FRAGE_STELLEN,
  },
  {
    name: "Wartet der Agent auf eine offene Rückfrage mit zwei Fragen, bekommt er beide genannt",
    consults: [{ ...offen, questions: ["Welcher Tag passt?", "Welche Uhrzeit passt?"] }],
    ersterAbruf: { facts: [], questions: ["Welcher Tag passt?", "Welche Uhrzeit passt?"], waitFor: "c0" },
    zweiterAbruf: NEUE_FRAGE_STELLEN,
  },
  {
    name: "Auf eine offene Frage, auf die schon gewartet wurde, wird nicht noch einmal gewartet",
    consults: [{ ...offen, openingAwaitedAt: IM_GESPRAECH }],
    ersterAbruf: NEUE_FRAGE_STELLEN,
    zweiterAbruf: NEUE_FRAGE_STELLEN,
  },
  {
    name: "Eine im Gespräch eingetroffene Antwort bekommt der Agent genau einmal",
    consults: [beantwortet],
    ersterAbruf: ANTWORT_LIEFERN,
    zweiterAbruf: NEUE_FRAGE_STELLEN,
  },
  {
    name: "Eine Antwort, die erst nach dem Warten eintrifft, bekommt der Agent genau einmal",
    consults: [{ ...beantwortet, openingAwaitedAt: IM_GESPRAECH }],
    ersterAbruf: ANTWORT_LIEFERN,
    zweiterAbruf: NEUE_FRAGE_STELLEN,
  },
  {
    name: "Eine schon ausgelieferte Antwort bekommt der Agent nicht noch einmal",
    consults: [{ ...beantwortet, deliveredAt: IM_GESPRAECH }],
    ersterAbruf: NEUE_FRAGE_STELLEN,
    zweiterAbruf: NEUE_FRAGE_STELLEN,
  },
  {
    name: "Eine vorhandene Antwort kommt vor dem Warten auf die nächste offene Frage",
    consults: [beantwortet, zweiteOffen],
    ersterAbruf: ANTWORT_LIEFERN,
    zweiterAbruf: AUF_C1_WARTEN,
  },
  {
    name: "Eine Antwort von vor Gesprächsbeginn kennt der Agent schon und bekommt sie nicht noch einmal",
    consults: [{ ...beantwortet, answeredAt: VOR_DEM_GESPRAECH_BEANTWORTET }],
    ersterAbruf: NEUE_FRAGE_STELLEN,
    zweiterAbruf: NEUE_FRAGE_STELLEN,
  },
  {
    name: "Auf eine erst im Gespräch gestellte Frage wird nicht als Frage vom Klingeln gewartet",
    consults: [{ ...offen, askedAt: IM_GESPRAECH }],
    ersterAbruf: NEUE_FRAGE_STELLEN,
    zweiterAbruf: NEUE_FRAGE_STELLEN,
  },
];

const zustandMit = (consults) => ({
  calls: [{ id: ANRUF, elBoundAt: GESPRAECHSBEGINN, context: { key_facts: ["Es geht um einen Termin.", "Donnerstag passt."] }, consults: structuredClone(consults) }],
});

function abruf(zustand, callId = ANRUF) {
  const { facts, questions, waitFor } = takeOpeningAnswerOrWaitImZustand(zustand, callId);
  return { facts, questions, waitFor };
}

for (const { name, consults, ersterAbruf, zweiterAbruf } of FAELLE)
  test(name, () => {
    const zustand = zustandMit(consults);
    assert.deepEqual(abruf(zustand), ersterAbruf, "erster Abruf");
    assert.deepEqual(abruf(zustand), zweiterAbruf, "zweiter Abruf");
  });

test("Zu einem unbekannten Anruf gibt es weder eine Antwort noch ein Warten", () => {
  assert.deepEqual(abruf(zustandMit([offen]), "call_10122_unbekannt"), NEUE_FRAGE_STELLEN);
});
