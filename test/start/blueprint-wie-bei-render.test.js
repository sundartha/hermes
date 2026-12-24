import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { parse } from "yaml";

const blueprint = parse(readFileSync(new URL("../../render.yaml", import.meta.url), "utf8"));
const gateway = blueprint.services.find((dienst) => dienst.type === "web" && dienst.runtime !== "static");

test("render.yaml beschreibt den bestehenden Gateway-Dienst Hermes: Render ordnet nach Namen zu, ein anderer Name legt einen zweiten Dienst an", () => {
  const { name, plan, startCommand } = gateway;
  assert.deepEqual({ name, plan, startCommand }, { name: "Hermes", plan: "0.5c-512mb", startCommand: "npm run start" });
});

test("render.yaml: jedes Ausrollen der Produktion uebertraegt vor dem Start des neuen Codes die Agent-Datei an ElevenLabs", () => {
  assert.equal(
    gateway.preDeployCommand,
    "npm run elevenlabs:push",
    "ohne preDeployCommand spricht die Produktion nach dem Ausrollen weiter mit dem alten Agenten",
  );
});

test("render.yaml nennt die bestehende Datenbank nur mit Region und Version, alles andere behält Render", () => {
  assert.deepEqual(blueprint.databases, [{ name: "hermes-db", region: "frankfurt", postgresMajorVersion: "16" }]);
});

test("render.yaml überschreibt keine Variable bei Render mit einem leeren Wert", () => {
  const variablen = blueprint.services.flatMap((dienst) => dienst.envVars);
  const leere = variablen.filter(({ value }) => value === null || value === "");
  assert.deepEqual(leere, []);
});

test("render.yaml lässt TELNYX_CALL_CONTROL_APP_ID so, wie sie bei Render steht", () => {
  const eintraege = gateway.envVars.filter((variable) => variable.key === "TELNYX_CALL_CONTROL_APP_ID");
  assert.deepEqual(eintraege, [{ key: "TELNYX_CALL_CONTROL_APP_ID", sync: false }]);
});
