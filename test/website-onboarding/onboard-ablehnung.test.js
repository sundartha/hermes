import { test } from "node:test";
import assert from "node:assert/strict";
import { onboardAblehnung, wiederholungAblehnung } from "../../src/kundenkonto/onboard-ablehnung.ts";

for (const [grund, antwort] of [
  ["tenant_cap", { status: 409, error: "tenant_cap" }],
  ["tenant_inactive", { status: 403, error: "tenant_inactive" }],
  ["Grund mit Leerzeichen", { status: 400, error: "onboard_rejected" }],
]) {
  test(`Wird eine Anmeldung mit dem Grund "${grund}" abgelehnt, lautet die Antwort ${antwort.status} ${antwort.error}`, () => {
    assert.deepEqual(onboardAblehnung(grund), antwort);
  });
}

for (const [grund, antwort] of [
  ["already_provisioned", { status: 409, error: "already_provisioned" }],
  ["tenant_cap", { status: 409, error: "tenant_cap" }],
  ["persist_error", { status: 503, error: "persist_error" }],
  ["grund_den_niemand_kennt", { status: 400, error: "grund_den_niemand_kennt" }],
  ["Grund mit Leerzeichen", { status: 400, error: "retry_rejected" }],
  ["", { status: 400, error: "retry_rejected" }],
  [undefined, { status: 400, error: "retry_rejected" }],
]) {
  test(`Stößt der Betreiber eine Nummer erneut an und der Grund der Ablehnung ist ${JSON.stringify(grund)}, lautet die Antwort ${antwort.status} ${antwort.error}`, () => {
    assert.deepEqual(wiederholungAblehnung(grund), antwort);
  });
}
