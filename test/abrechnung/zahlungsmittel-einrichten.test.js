import test from "node:test";
import assert from "node:assert/strict";
import { requirePublicUrl, ERROR_SERVER_UNCONFIGURED } from "../../src/billing/payment-gate.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

const HTTP_SERVER_ERROR = 500;

function fakeRes() {
  const gesendet = { statusCode: null, body: null };
  return Object.assign(gesendet, {
    status: (code) => Object.assign(gesendet, { statusCode: code }),
    json: (body) => Object.assign(gesendet, { body }),
  });
}

test("requirePublicUrl: publicUrl gesetzt -> true, res unberuehrt", () => {
  const res = fakeRes();
  assert.equal(requirePublicUrl(res, withConfigNamespaces({ publicUrl: "https://agent.test" })), true);
  assert.equal(res.statusCode, null);
});

test("requirePublicUrl: publicUrl leer -> 500 + Code server_unconfigured, kein Klartext", () => {
  const res = fakeRes();
  assert.equal(requirePublicUrl(res, withConfigNamespaces({ publicUrl: "" })), false);
  assert.equal(res.statusCode, HTTP_SERVER_ERROR);
  assert.deepEqual(res.body, { error: ERROR_SERVER_UNCONFIGURED });
});
