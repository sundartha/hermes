import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { gebauteKonfiguration } from "../gemeinsam/gebaute-konfiguration.js";

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function readEnvValue(text, name) {
  const m = text.match(new RegExp(`^${name}=(.+)$`, "m"));
  if (!m) throw new Error(`${name} nicht in .env.example gefunden`);
  return m[1].trim();
}

function gebauteStandardwerte(felderJeVariable) {
  const ohneVariablen = Object.fromEntries(Object.keys(felderJeVariable).map((name) => [name, undefined]));
  const gebaut = gebauteKonfiguration(ohneVariablen, Object.values(felderJeVariable));
  return Object.fromEntries(Object.entries(felderJeVariable).map(([name, feld]) => [name, gebaut[feld]]));
}

const RETENTION_DAYS_DEFAULT = 30;

test("LAW-15 (Mechanismus, gruen) - der Retention-Default 30 stimmt in src/config.ts und .env.example ueberein", () => {
  const standard = gebauteStandardwerte({ RETENTION_DAYS: "privacy.retentionDays" });
  const envExample = fs.readFileSync(path.join(REPO_ROOT, ".env.example"), "utf8");
  assert.equal(standard.RETENTION_DAYS, RETENTION_DAYS_DEFAULT);
  assert.equal(Number(readEnvValue(envExample, "RETENTION_DAYS")), RETENTION_DAYS_DEFAULT);
});

test("#8555 K6.2: DIAGNOSTIC_RETENTION_DAYS wird von der Konfiguration nicht gelesen und steht weder in .env.example noch in render.yaml", () => {
  const name = "DIAGNOSTIC_RETENTION_DAYS";
  const { privacy } = gebauteKonfiguration({ [name]: "47" }, ["privacy"]);
  const envExample = fs.readFileSync(path.join(REPO_ROOT, ".env.example"), "utf8");
  const renderYaml = fs.readFileSync(path.join(REPO_ROOT, "render.yaml"), "utf8");
  assert.ok(!Object.values(privacy).includes(47), `die gesetzte Diagnose-Frist landet nirgends in der Konfiguration: ${JSON.stringify(privacy)}`);
  assert.ok(!Object.keys(privacy).some((feld) => /diagnos/i.test(feld)), `privacy hat kein Diagnose-Feld mehr: ${Object.keys(privacy).join(", ")}`);
  assert.ok(!envExample.includes(name), ".env.example nennt die entfallene Diagnose-Frist nicht mehr");
  assert.ok(!renderYaml.includes(name), "render.yaml setzt die entfallene Diagnose-Frist nicht mehr");
});

test("IE3-7: ELEVENLABS_INBOUND_ENABLED ist weder in src/config.ts noch in .env.example oder render.yaml gefuehrt (Schalter gestrichen)", () => {
  const name = "ELEVENLABS_INBOUND_ENABLED";
  const standard = gebauteStandardwerte({ [name]: "voice.elevenLabsInbound" });
  const envExample = fs.readFileSync(path.join(REPO_ROOT, ".env.example"), "utf8");
  const renderYaml = fs.readFileSync(path.join(REPO_ROOT, "render.yaml"), "utf8");
  assert.equal(typeof standard[name], "object");
  assert.equal("enabled" in standard[name], false, "src/config.ts liest den Schalter nicht mehr");
  assert.ok(!envExample.includes(name), ".env.example");
  assert.ok(!renderYaml.includes(name), "render.yaml");
});

test("IE2: die Geld-Wache entfaellt, BUDGET_WATCHDOG_INTERVAL_MS steht weder in .env.example noch in render.yaml", () => {
  const name = "BUDGET_WATCHDOG_INTERVAL_MS";
  const envExample = fs.readFileSync(path.join(REPO_ROOT, ".env.example"), "utf8");
  const renderYaml = fs.readFileSync(path.join(REPO_ROOT, "render.yaml"), "utf8");
  assert.ok(!envExample.includes(name), ".env.example nennt die entfallene Einstellung der Geld-Wache nicht mehr");
  assert.ok(!renderYaml.includes(name), "render.yaml setzt die entfallene Einstellung der Geld-Wache nicht mehr");
});

test("#7975: die Einstellungen der Kostendecke stehen weder in .env.example noch in render.yaml", () => {
  const envExample = fs.readFileSync(path.join(REPO_ROOT, ".env.example"), "utf8");
  const renderYaml = fs.readFileSync(path.join(REPO_ROOT, "render.yaml"), "utf8");
  for (const name of ["MAX_BUDGET_EUR", "DEFAULT_TENANT_BUDGET_CENTS", "PLATFORM_SPEND_WARN_PERCENT", "BUDGET_MONTH_ENABLED"]) {
    assert.ok(!envExample.includes(name), `.env.example nennt die entfallene Einstellung ${name} der Kostendecke nicht mehr`);
    assert.ok(!renderYaml.includes(name), `render.yaml setzt die entfallene Einstellung ${name} der Kostendecke nicht mehr`);
  }
});
