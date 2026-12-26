import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../helpers.js";

test("P14: public/tenant.html existiert nicht mehr", () => {
  assert.equal(
    fs.existsSync(path.join(ROOT, "public/tenant.html")),
    false,
    "das alte Kunden-Dashboard ist geloescht (Owner-Entscheidung 2026-07-27)",
  );
});
