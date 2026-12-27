import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeCallResult,
  stripResultEvidence,
  resultCardView,
} from "../../src/begriffe/call-result.ts";

const ohne = {};

test("Ergebniskarte: jedes Feld kommt allein an, leere und falsche Werte bleiben leer", () => {
  const felder = [
    [{ outcome: "Ok" }, "outcome", "Ok"],
    [{ commitments: ["a"] }, "commitments", ["a"]],
    [{ counterparty_commitments: ["b"] }, "counterpartyCommitments", ["b"]],
    [{ open_points: ["c"] }, "openPoints", ["c"]],
    [{ facts: ["d"] }, "facts", ["d"]],
  ];
  for (const [eingabe, schluessel, erwartet] of felder) {
    const karte = normalizeCallResult(eingabe, ohne);
    assert.deepEqual(karte[schluessel], erwartet, schluessel);
  }
  for (const eingabe of [{ outcome: "  ", commitments: ["", "  "] }, { outcome: 5, commitments: [1, null] }, undefined, null]) {
    const { outcome, commitments, nextSteps } = normalizeCallResult(eingabe, ohne);
    assert.deepEqual({ outcome, commitments, nextSteps }, { outcome: null, commitments: [], nextSteps: [] });
  }
});

test("Ergebniskarte: Text wird getrimmt und bei 200 Zeichen gekappt, 200 bleibt ganz", () => {
  assert.equal(normalizeCallResult({ outcome: "  hallo  " }, ohne).outcome, "hallo");
  assert.equal(normalizeCallResult({ outcome: "y".repeat(200) }, ohne).outcome.length, 200);
  assert.equal(normalizeCallResult({ outcome: "z".repeat(201) }, ohne).outcome.length, 200);
  const [fakt] = normalizeCallResult({ facts: ["f".repeat(300)] }, ohne).facts;
  assert.equal(fakt.length, 200);
});

test("Ergebniskarte: Listen nehmen höchstens 3 Einträge, leere zählen nicht mit", () => {
  const karte = normalizeCallResult(
    {
      commitments: ["", "a", " ", "b", "c", "d"],
      counterparty_commitments: ["1", "2", "3", "4"],
      open_points: ["o1", "o2", "o3", "o4"],
      facts: ["f1", "f2", "f3", "f4"],
    },
    ohne,
  );
  assert.deepEqual(karte.commitments, ["a", "b", "c"]);
  assert.deepEqual(karte.counterpartyCommitments, ["1", "2", "3"]);
  assert.deepEqual(karte.openPoints, ["o1", "o2", "o3"]);
  assert.deepEqual(karte.facts, ["f1", "f2", "f3"]);
  assert.deepEqual(normalizeCallResult({ facts: ["a", "b", "c"] }, ohne).facts, ["a", "b", "c"]);
});

test("Ergebnisbeleg: Entfernen meldet echte Änderung", () => {
  const mit = { result: { outcome: "x", evidence: ["a"] } };
  assert.deepEqual(stripResultEvidence(mit), { outcome: "x" });
  assert.deepEqual(mit.result, { outcome: "x", evidence: ["a"] });
  const ohneBeleg = { result: { outcome: "x" } };
  assert.equal(stripResultEvidence(ohneBeleg), null);
  assert.deepEqual(ohneBeleg.result, { outcome: "x" });
  assert.equal(stripResultEvidence({}), null);
  assert.equal(stripResultEvidence({ result: null }), null);
});

test("Ergebnisansicht: Vorgaben ohne Karte und Umbenennung der Felder", () => {
  const texte = ({ outcome, commitments, counterparty_commitments, open_points }) => ({ outcome, commitments, counterparty_commitments, open_points });
  assert.deepEqual(texte(resultCardView(undefined)), {
    outcome: null,
    commitments: [],
    counterparty_commitments: [],
    open_points: [],
  });
  assert.deepEqual(resultCardView(null).commitments, []);
  assert.deepEqual(
    texte(resultCardView({
      outcome: "o",
      commitments: ["c"],
      counterpartyCommitments: ["k"],
      openPoints: ["p"],
      facts: ["nicht sichtbar"],
    })),
    { outcome: "o", commitments: ["c"], counterparty_commitments: ["k"], open_points: ["p"] },
  );
});
