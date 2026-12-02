import assert from "node:assert/strict";
import { test } from "node:test";

import { freigabeBefunde } from "../../tools/freigabe.mjs";
import { APPROVERS } from "../../tools/github.mjs";

const KOPF = "a".repeat(40);
const ALTER_STAND = "b".repeat(40);
const BAU_AGENT = { login: "sundartha-agent[bot]" };
const PRUEFUNGSDATEI = [{ status: "M", pfad: ".github/workflows/ci.yml" }];
const PULL = { head: { sha: KOPF }, user: BAU_AGENT };

function urteil(login, state, stand) {
  return { user: { login }, state, commit_id: stand };
}

test("SG-21 die Freigabe von sundartha-pruefer[bot] auf dem aktuellen Kopf zählt als KI-Urteil", () => {
  const befunde = freigabeBefunde(PULL, [urteil("sundartha-pruefer[bot]", "APPROVED", KOPF)], PRUEFUNGSDATEI);
  assert.deepEqual(befunde, []);
});

test("SG-21 sundartha-pruefer[bot] auf altem Stand oder nach späterer Ablehnung zählt nicht", () => {
  const veraltet = freigabeBefunde(PULL, [urteil("sundartha-pruefer[bot]", "APPROVED", ALTER_STAND)], PRUEFUNGSDATEI);
  assert.equal(veraltet.length, 1);
  const abgelehnt = freigabeBefunde(
    PULL,
    [urteil("sundartha-pruefer[bot]", "APPROVED", KOPF), urteil("sundartha-pruefer[bot]", "CHANGES_REQUESTED", KOPF)],
    PRUEFUNGSDATEI,
  );
  assert.equal(abgelehnt.length, 1);
});

test("SG-21 sundartha-freigabe[bot] zählt nicht mehr, und APPROVERS bleibt Antonio und Jonas", () => {
  const alt = freigabeBefunde(PULL, [urteil("sundartha-freigabe[bot]", "APPROVED", KOPF)], PRUEFUNGSDATEI);
  assert.equal(alt.length, 1);
  assert.match(alt[0], /Es fehlt das KI-Urteil/);
  assert.deepEqual(APPROVERS, ["Antonio20045", "jonas986"]);
});
