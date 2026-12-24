import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { parse } from "yaml";

const lies = (datei) => parse(readFileSync(new URL(`../../${datei}`, import.meta.url), "utf8"));

test("render-staging.yaml überschreibt keine Variable bei Render mit einem leeren Wert", () => {
  const staging = lies("render-staging.yaml");
  const leere = staging.services
    .flatMap((dienst) => (dienst.envVars ?? []).map((variable) => ({ dienst: dienst.name, ...variable })))
    .filter((variable) => {
      if (variable.fromGroup) return false;
      if (variable.sync === false) return false;
      return variable.value === undefined || variable.value === null || variable.value === "";
    });
  assert.deepEqual(leere, []);
});

test("kein Dienst steht in render.yaml und render-staging.yaml zugleich: Render ordnet nach Namen zu, ein Dienst in zwei Blueprints verhält sich unvorhersehbar", () => {
  const produktion = new Set(lies("render.yaml").services.map((dienst) => dienst.name));
  const staging = lies("render-staging.yaml").services.map((dienst) => dienst.name);
  assert.deepEqual(
    staging.filter((name) => produktion.has(name)),
    [],
  );
});
