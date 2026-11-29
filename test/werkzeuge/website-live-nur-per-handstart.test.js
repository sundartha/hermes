import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { parse } from "yaml";

const dienste = parse(readFileSync(new URL("../../render.yaml", import.meta.url), "utf8")).services;
const web = dienste.find((eintrag) => eintrag.name === "hermes-web");

test("Die Live-Website hermes-web steht in render.yaml auf autoDeploy false und baut nicht bei jedem Merge", () => {
  assert.equal(web.autoDeploy, false);
  assert.equal(web.autoDeployTrigger ?? "off", "off");
});
