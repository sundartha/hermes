import assert from "node:assert/strict";
import { test } from "node:test";

import { ausrollenMitTestuhr, repositoryAufGithub } from "../helpers/github-fuer-ausrollen.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });

for (const [fall, healthz] of [
  ["nicht antwortet", [503, {}]],
  ["keinen gültigen Commit meldet", [200, { ok: true, commit: "unbekannt" }]],
]) {
  test(`Ein geprüfter Commit von master darf nicht in die Produktion, wenn die Produktion ${fall}`, ZEITGRENZE, async (t) => {
    const github = repositoryAufGithub(t);
    const { gruen, protokoll, auftraege } = await ausrollenMitTestuhr(t, { github, commit: github.commit(), healthz });
    assert.equal(gruen, false, protokoll);
    assert.match(protokoll, /Produktion/);
    assert.doesNotMatch(protokoll, /darf in die Produktion/);
    assert.deepEqual(auftraege, [], protokoll);
  });
}
