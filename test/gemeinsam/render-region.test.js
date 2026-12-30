import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { parse } from "yaml";

const RENDER_YAML = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "render.yaml");
const NON_EU_REGIONS = ["oregon", "ohio", "virginia", "singapore"];

const yaml = fs.readFileSync(RENDER_YAML, "utf8");

test("render.yaml: jeder Dienst, der Hermes ausführt, läuft in Frankfurt", () => {
  const dienste = parse(yaml).services.filter(({ runtime }) => runtime !== "static");
  assert.ok(dienste.length > 0, "render.yaml nennt keinen Dienst, der Hermes ausführt");
  const ausserhalb = dienste.filter(({ region }) => region !== "frankfurt").map(({ name, region }) => ({ name, region }));
  assert.deepEqual(ausserhalb, [], "Dienste ohne region: frankfurt");
});

test("render.yaml nutzt KEINE bekannte Nicht-EU-Region (fail-closed)", () => {
  for (const region of NON_EU_REGIONS) {
    assert.ok(!new RegExp(`region:\\s*${region}`).test(yaml), `Nicht-EU-Region ${region} gesetzt`);
  }
});
