import assert from "node:assert/strict";
import { test } from "node:test";
import { oeffneFassadeAufPglite } from "../pg-helpers.js";

const {
  speicher: { speicherBereiche },
} = await oeffneFassadeAufPglite();

const KUENDIGUNG = [
  ["cancellationMailPending", ["t_a"], { pending: true, receivedAt: "x" }],
  ["setCancellationMailPending", ["t_a", { pending: false }], { id: "t_a" }],
  ["tenantsPendingCancellationMail", [], [{ id: "t_a" }]],
  ["setTenantSubscription", ["t_a", { cancelAtPeriodEnd: true }], { id: "t_a" }],
];

function attrappe(tabelle) {
  const aufrufe = [];
  const speicher = {};
  for (const [name, , ergebnis] of tabelle) {
    speicher[name] = (...args) => {
      aufrufe.push([name, ...args]);
      return ergebnis;
    };
  }
  return { speicher, aufrufe };
}

test("kuendigung: jede Bereichsfunktion liefert ein Promise mit Argumenten und Ergebnis der Speicherfunktion", async () => {
  const { speicher, aufrufe } = attrappe(KUENDIGUNG);
  const funktionen = speicherBereiche(speicher).kuendigung;
  assert.deepEqual(Object.keys(funktionen), KUENDIGUNG.map(([name]) => name));
  for (const [name, args, ergebnis] of KUENDIGUNG) {
    const antwort = funktionen[name](...args);
    assert.ok(antwort instanceof Promise, name);
    assert.deepEqual(await antwort, ergebnis, name);
  }
  assert.deepEqual(aufrufe, KUENDIGUNG.map(([name, args]) => [name, ...args]));
});

test("kuendigung: Speicherfunktionen werden erst beim Aufruf gelesen und ein Wurf wird zur Ablehnung", async () => {
  const { speicher } = attrappe(KUENDIGUNG);
  const funktionen = speicherBereiche(speicher).kuendigung;
  speicher.cancellationMailPending = () => "spaet";
  assert.equal(await funktionen.cancellationMailPending("t_a"), "spaet");
  speicher.cancellationMailPending = () => {
    throw new Error("kaputt");
  };
  await assert.rejects(funktionen.cancellationMailPending("t_a"), /kaputt/);
});
