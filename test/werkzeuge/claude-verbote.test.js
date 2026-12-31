import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const EINSTELLUNGEN = fileURLToPath(new URL("../../.claude/settings.json", import.meta.url));

function verbote() {
  const einstellungen = JSON.parse(readFileSync(EINSTELLUNGEN, "utf8"));
  return einstellungen.permissions.deny;
}

const SCHUTZ = [
  "Bash(git push * master)",
  "Bash(git push --force)",
  "Bash(git push * +*)",
  "mcp__render__trigger_deploy",
  "mcp__render__update_environment_variables",
  "mcp__telnyx__invoke_api_endpoint",
  "Read(//**/.env)",
  "Edit(//**/.env)",
  "Read(//**/.claude/settings.local.json)",
];

for (const regel of SCHUTZ) {
  test(`.claude/settings.json behält das Schutzverbot ${regel}`, () => {
    assert.ok(verbote().includes(regel), `deny-Eintrag ${regel} fehlt`);
  });
}
