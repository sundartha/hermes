import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { parse } from "yaml";

const RENDER_YAML = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "render.yaml");
const yaml = fs.readFileSync(RENDER_YAML, "utf8");

test("render.yaml: jeder Dienst, der Hermes ausführt, und die Datenbank laufen in Frankfurt", () => {
  const { services, databases } = parse(yaml);
  const dienste = services.filter(({ runtime }) => runtime !== "static");
  assert.ok(dienste.length > 0, "render.yaml nennt keinen Dienst, der Hermes ausführt");
  assert.ok(databases.length > 0, "render.yaml nennt keine Datenbank");
  const ausserhalb = [...dienste, ...databases].filter(({ region }) => region !== "frankfurt").map(({ name, region }) => ({ name, region }));
  assert.deepEqual(ausserhalb, [], "Dienste und Datenbanken ohne region: frankfurt");
});
