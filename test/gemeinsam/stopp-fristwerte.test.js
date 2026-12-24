import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const LESE_SKRIPT = `import { config } from "./src/config.ts"; process.stdout.write(String(config.server.shutdownDrainTimeoutMs));`;

function drainFrist(wert) {
  const env = { ...process.env };
  delete env.SHUTDOWN_DRAIN_TIMEOUT_MS;
  if (wert !== undefined) env.SHUTDOWN_DRAIN_TIMEOUT_MS = wert;
  return execFileSync(process.execPath, ["--input-type=module", "-e", LESE_SKRIPT], {
    cwd: WURZEL,
    env,
    encoding: "utf8",
  });
}

test("Fristwerte: 110000 wird als Gesamtfrist gelesen", () => {
  assert.equal(drainFrist("110000"), "110000");
});

test("Fristwerte: 110001 wird auf den Deckel 110000 gekuerzt", () => {
  assert.equal(drainFrist("110001"), "110000");
});

test("Fristwerte: ohne Variable bleibt die Gesamtfrist bei 8000", () => {
  assert.equal(drainFrist(undefined), "8000");
});
