import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { AA_NORMAL_TEXT, RATIO_DECIMALS, contrastOf } from "./kontrast.js";

const SHELL_RUNNER = fileURLToPath(new URL("./rueckkehr-dom-shell.js", import.meta.url));
const run = promisify(execFile);

const PHONE_WIDTH = 390;
const MIN_TOUCH_PX = 44;
const CONTROLS = ["private-number-input", "private-number-save", "private-number-clear", "billing-portal", "cancel-link"];
const TEXTS = [...CONTROLS, "billing-section__title", "private-number-status", "billing-footnote"];

let workDir;
let seen;

function assertMeasured(entries, expected) {
  const names = new Set(entries.map(({ name }) => name));
  assert.deepEqual(expected.filter((name) => !names.has(name)), [], "Auf der Seite nicht gefunden");
}

before(async () => {
  const site = buildSite(".dashboard-karten-", "dist-dashboard-karten");
  workDir = site.workDir;
  const options = JSON.stringify({ width: PHONE_WIDTH });
  const { stdout } = await run(process.execPath, [SHELL_RUNNER, site.distDir, "/app", options]);
  seen = JSON.parse(stdout);
  assert.deepEqual(seen.errors, [], "Fehler beim Ausführen der Seite");
});

after(() => {
  removeBuild(workDir);
});

test(`Kundenbereich am Handy: jeder Knopf, Link und jedes Feld der Karten ist mindestens ${MIN_TOUCH_PX} px hoch`, () => {
  assertMeasured(seen.controls, CONTROLS);
  const tooSmall = seen.controls.filter(({ minHeight }) => !(parseFloat(minHeight) >= MIN_TOUCH_PX));
  assert.deepEqual(tooSmall.map(({ name, minHeight }) => `${name}: ${minHeight || "keine Mindesthöhe"}`), []);
});

test("Kundenbereich mit Tastatur: jeder Knopf, Link und jedes Feld der Karten zeigt, dass es ausgewählt ist", () => {
  assertMeasured(seen.controls, CONTROLS);
  const unmarked = seen.controls.filter(({ focusMarked }) => !focusMarked);
  assert.deepEqual(unmarked.map(({ name }) => name), []);
});

test("Kundenbereich: jeder Text der Karten hebt sich lesbar vom Hintergrund ab", () => {
  assertMeasured(seen.cardTexts, TEXTS);
  const unreadable = seen.cardTexts
    .map(({ name, look }) => ({ name, ratio: contrastOf(look) }))
    .filter(({ ratio }) => ratio < AA_NORMAL_TEXT);
  assert.deepEqual(unreadable.map(({ name, ratio }) => `${name}: Kontrast ${ratio.toFixed(RATIO_DECIMALS)}`), []);
});
