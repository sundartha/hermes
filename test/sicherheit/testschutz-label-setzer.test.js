import assert from "node:assert/strict";
import { test } from "node:test";

import { APPROVERS, FREIGABE_APP } from "../../tools/github.mjs";
import * as testschutz from "../../tools/testschutz.mjs";

const LABEL = "verhalten-geaendert";

function ereignis(event, login, name = LABEL) {
  return { event, label: { name }, actor: { login } };
}

const FAELLE = [
  ["Antonio20045 setzt das Label", [ereignis("labeled", "Antonio20045")], "Antonio20045"],
  ["jonas986 setzt das Label", [ereignis("labeled", "jonas986")], "jonas986"],
  ["die Prüf-App setzt das Label", [ereignis("labeled", FREIGABE_APP)], FREIGABE_APP],
  ["der Bau-Agent setzt das Label", [ereignis("labeled", "sundartha-agent[bot]")], null],
  ["ein Fremder setzt das Label", [ereignis("labeled", "fremder")], null],
  ["ohne Handelnden", [{ event: "labeled", label: { name: LABEL } }], null],
  ["Label wieder entfernt", [ereignis("labeled", "Antonio20045"), ereignis("unlabeled", "Antonio20045")], null],
  ["andere Labels zählen nicht", [ereignis("labeled", "Antonio20045", "wackelig")], null],
  ["das letzte Setzen zählt", [ereignis("labeled", "Antonio20045"), ereignis("labeled", "fremder")], null],
  ["keine Ereignisse", [], null],
];

for (const [name, ereignisse, erwartet] of FAELLE) {
  test(`Testschutz-Label: ${name}`, () => {
    assert.equal(testschutz.labelSetzer(ereignisse), erwartet);
  });
}

test("Testschutz-Ausweg nennt Antonio, Jonas und die Prüf-App als Setzer", () => {
  for (const login of [...APPROVERS, FREIGABE_APP]) assert.ok(testschutz.TESTSCHUTZ_AUSWEG.includes(login), login);
});

test("Die Prüf-App ist kein Live-Freigeber und kein Merge-Berechtigter", () => {
  assert.equal(APPROVERS.includes(FREIGABE_APP), false);
});
