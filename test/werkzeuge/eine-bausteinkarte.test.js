import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const ORTE = ["tools", "src", ".dependency-cruiser.cjs", "eslint.config.js", "package.json", "CLAUDE.md", ".claude"];

test("es gibt genau eine Karte der Bereiche: tools/bereiche.json ist gelöscht", () => {
  assert.equal(existsSync(join(WURZEL, "tools/bereiche.json")), false, "tools/bereiche.json gibt es nicht mehr, die Karte ist tools/bausteine.json");
});

test("kein Werkzeug, keine Prüfung und keine Anleitung verweist mehr auf bereiche.json", () => {
  const suche = spawnSync("git", ["grep", "-n", "bereiche.json", "--", ...ORTE], { cwd: WURZEL, encoding: "utf8" });
  assert.equal(suche.stdout, "", "git grep findet bereiche.json in tools, src, Konfiguration und Anleitungen nicht mehr");
});
