import { test } from "node:test";
import assert from "node:assert/strict";
import { tenantIdForSubject } from "../../src/begriffe/mandant.ts";

test("tenantIdForSubject: deterministisch (t_ + sub)", () => {
  assert.equal(tenantIdForSubject("sub-x"), "t_sub-x");
  assert.equal(tenantIdForSubject("u1"), "t_u1");
});
