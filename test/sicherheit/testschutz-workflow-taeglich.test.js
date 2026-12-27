import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const WACKLER = fileURLToPath(new URL("../../.github/workflows/wackler.yml", import.meta.url));

test("Der tägliche Workflow wackler.yml darf nur Issues schreiben, sonst nur lesen", () => {
  const { jobs, permissions: fuerAlle } = parse(readFileSync(WACKLER, "utf8"));
  const rechte = Object.fromEntries(Object.entries(jobs).map(([name, { permissions = fuerAlle }]) => [name, permissions]));
  assert.deepEqual(rechte, { "wackler-schliessen": { contents: "read", issues: "write", actions: "read" } });
});
