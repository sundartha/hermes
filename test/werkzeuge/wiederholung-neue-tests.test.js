import assert from "node:assert/strict";
import { test } from "node:test";

import { wiederholungsTests } from "../../tools/pruefen.mjs";

test("nur Testdateien werden wiederholt, sortiert", () => {
  const dateien = ["src/a.js", "test/b/z.test.js", "test/b/a.test.ts", "test/b/hilfe.js", "tools/pruefen.mjs"];
  assert.deepEqual(wiederholungsTests(dateien), ["test/b/a.test.ts", "test/b/z.test.js"]);
});
