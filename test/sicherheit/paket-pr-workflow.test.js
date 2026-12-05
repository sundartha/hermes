import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ORDNER = fileURLToPath(new URL("../../.github/workflows/", import.meta.url));
const lies = (name) => readFileSync(`${ORDNER}${name}.yml`, "utf8");
const alle = () => readdirSync(ORDNER).filter((datei) => datei.endsWith(".yml")).map((datei) => ({ name: datei.replace(/\.yml$/, ""), text: readFileSync(`${ORDNER}${datei}`, "utf8") }));
const PAKET_JOB = /^ {2}paket-pr:\n((?: {4}.*\n|\n)+)/m;

function paketJob() {
  const treffer = PAKET_JOB.exec(lies("node-erkennung"));
  assert.ok(treffer, "Job paket-pr fehlt in node-erkennung.yml");
  return treffer[1];
}

function nachgestartet(text) {
  const abschnitt = /^ {2}workflow_run:\n((?: {4}.*\n)+)/m.exec(text)?.[1] ?? "";
  return [...abschnitt.matchAll(/workflows:\s*\[([^\]]*)\]/g)].flatMap(([, liste]) => liste.split(",").map((name) => name.trim().replace(/^["']|["']$/g, "")));
}

test("Die Meldung läuft bei einem Push nach paket/**, ohne Rechte, ohne Geheimnis und ohne Code aus dem Repo", () => {
  const text = lies("paket-gemeldet");
  assert.match(text, /^on:\n {2}push:\n {4}branches: \["paket\/\*\*"\]\n/m);
  assert.match(text, /^permissions: \{\}$/m);
  assert.doesNotMatch(text, /secrets\.|uses:|checkout|environment:/);
  assert.doesNotMatch(text, /\$\{\{/);
});

test("Der Job Paket-PR startet nach der Meldung, läuft in der Umgebung paket-pr und checkt den Paket-Zweig nicht aus", () => {
  assert.deepEqual(nachgestartet(lies("node-erkennung")), ["paket-gemeldet", "Freigabe"]);
  assert.match(lies("node-erkennung"), /types: \[completed\]/);
  const job = paketJob();
  assert.match(job, /^ {4}name: Paket-PR$/m);
  assert.match(job, /^ {4}environment: paket-pr$/m);
  assert.match(job, /^ {4}permissions:\n {6}contents: read\n(?! {6})/m);
  assert.doesNotMatch(job, /^\s+ref:|head_sha|head_branch.*checkout/m);
  assert.match(job, /persist-credentials: false/);
  assert.match(job, /github\.event\.workflow_run\.conclusion == 'success'/);
});

test("Pushes der App selbst und fremde Repos überspringt der Job", () => {
  const job = paketJob();
  assert.match(job, /github\.event\.workflow_run\.actor\.login != 'sundartha-agent\[bot\]'/);
  assert.match(job, /github\.event\.workflow_run\.head_repository\.full_name == github\.repository/);
});

test("Der Zweigname steht nur in env, nie im run-Text, und der Schlüssel geht über die Standardeingabe", () => {
  const job = paketJob();
  const lauf = /run: (.*mutation-laeufe\.mjs.*)\n/.exec(job)?.[1];
  assert.equal(lauf, `printf '%s' "$APP_KEY" | node tools/mutation-laeufe.mjs paket-pr --app-id "$APP_ID" --repo "$REPO" --branch "$BRANCH"`);
  assert.match(job, /^ {10}BRANCH: \$\{\{ github\.event\.workflow_run\.head_branch \}\}$/m);
  assert.match(job, /^ {10}APP_ID: \$\{\{ secrets\.SUNDARTHA_AGENT_APP_ID \}\}$/m);
  assert.match(job, /^ {10}APP_KEY: \$\{\{ secrets\.SUNDARTHA_AGENT_PRIVATE_KEY \}\}$/m);
  const runZeilen = job.split("\n").filter((zeile) => /run:/.test(zeile));
  for (const zeile of runZeilen) assert.doesNotMatch(zeile, /\$\{\{/);
});

test("Die Geheimnisse der App stehen nur in den Jobs Paket-PR und Einreihen und der Wochenlauf läuft nicht bei workflow_run", () => {
  const mitSchluessel = alle().filter(({ text }) => /SUNDARTHA_AGENT_/.test(text)).map(({ name }) => name);
  assert.deepEqual(mitSchluessel, ["node-erkennung"]);
  const text = lies("node-erkennung");
  const einreihen = text.slice(text.indexOf("  einreihen:"));
  const ohneJobs = text.replace(paketJob(), "").replace(einreihen, "");
  assert.doesNotMatch(ohneJobs, /SUNDARTHA_AGENT_/);
  assert.match(ohneJobs, /^ {4}if: github\.event_name != 'workflow_run'$/m);
});

test("Kein Workflow startet sich über workflow_run selbst nach", () => {
  for (const { name, text } of alle()) {
    const eigener = /^name: (.+)$/m.exec(text)?.[1].trim();
    assert.ok(eigener, name);
    assert.ok(!nachgestartet(text).includes(eigener), `${name} startet sich selbst nach`);
  }
});
