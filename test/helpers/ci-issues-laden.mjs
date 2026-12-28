import assert from "node:assert/strict";

const MODI_FUNKTIONEN = ["mutationNachMerge", "ursprungsNummer", "wartetAuf", "wacklerAuswerten", "wacklerErfassen", "stabilAuswerten", "stabileWacklerSchliessen"];

export async function ladeCiIssues() {
  try {
    return await import("../../tools/ci-issues.mjs");
  } catch (fehler) {
    const meldung = `Das Werkzeug der Modi --mutation-nach-merge, --wackler und --stabil liegt unter tools/ci-issues.mjs: ${fehler.message}`;
    return Object.fromEntries(MODI_FUNKTIONEN.map((name) => [name, () => assert.fail(meldung)]));
  }
}
