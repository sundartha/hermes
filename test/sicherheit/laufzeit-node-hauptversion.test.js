import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { laufBefunde } from "../../tools/freigabe.mjs";

const WURZEL = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const KOPF = "a".repeat(40);
const SETUP_NODE = `actions/setup-node@${"8".repeat(40)}`;
const NODE_NPM_CI = "./.github/actions/node-npm-ci";
const AKTION_PFAD = ".github/actions/node-npm-ci/action.yml";
const CI = ".github/workflows/ci.yml";
const STAGING = ".github/workflows/staging.yml";
const NODE_ERKENNUNG = ".github/workflows/node-erkennung.yml";
const LAUFZEIT_NVMRC = "22.23.5\n";
const OHNE_LABEL = "Node-Hauptversion ohne Label node-hauptversion.";
const BRAUCHT_JA = "Node-Hauptversion braucht Antonios Ja";
const ECHTE_AKTION = readFileSync(join(WURZEL, AKTION_PFAD), "utf8");
const ECHTE_CI = readFileSync(join(WURZEL, CI), "utf8");
const ECHTE_NODE_ERKENNUNG = readFileSync(join(WURZEL, NODE_ERKENNUNG), "utf8");
const ECHTES_SETUP_NODE = /uses: (actions\/setup-node@\w+)/.exec(ECHTE_NODE_ERKENNUNG)[1];
const JETZT = Date.parse("2026-12-07T12:00:00Z");

const BASIS_DATEIEN = { ".nvmrc": LAUFZEIT_NVMRC, [AKTION_PFAD]: ECHTE_AKTION };

const ALLES_ALT = {
  veroeffentlicht: async () => new Date(JETZT - 400 * 86_400_000).toISOString(),
  kopfGepusht: async () => new Date(JETZT - 400 * 86_400_000).toISOString(),
  ersterFix: async () => false,
  nodeLtsSeit: async () => "2025-01-01",
  queueEintraege: async () => [],
  liegtVor: async () => false,
  pull: async () => ({ head: { ref: "paket/fach" }, labels: [] }),
  offenePRs: async () => [],
  dateienVon: async () => [],
  notAus: async () => [],
};

function status([alt, neu]) {
  if (alt === undefined) return "A";
  return neu === undefined ? "D" : "M";
}

function lauf(aenderung, basisDateien = BASIS_DATEIEN) {
  const pull = { number: 7340, head: { sha: KOPF, ref: "paket/7239-h1" }, base: { ref: "master" }, title: "Probe verschieben", user: { login: "sundartha-agent[bot]" }, labels: [] };
  const dateien = Object.entries(aenderung).map(([pfad, staende]) => ({ status: status(staende), pfad }));
  const lesen = (ref, pfad) => (Object.hasOwn(aenderung, pfad) ? aenderung[pfad][ref === "basis" ? 0 : 1] : basisDateien[pfad]);
  return laufBefunde({ pull, reviews: [], dateien, imQueue: true, basis: "basis", kopf: "kopf", lesen, jetzt: JETZT, quellen: ALLES_ALT });
}

async function istFrei(aenderung, basisDateien) {
  const befunde = await lauf(aenderung, basisDateien);
  const nodeBefunde = befunde.filter((befund) => /node-hauptversion/i.test(befund));
  assert.deepEqual(nodeBefunde, [], `erwartet: kein Befund zur Node-Hauptversion, die Laufzeit bleibt; bekommen: ${befunde.join(" | ")}`);
}

async function brauchtBeideBefunde(aenderung, basisDateien) {
  const befunde = await lauf(aenderung, basisDateien);
  assert.ok(befunde.includes(OHNE_LABEL), `erwartet: „${OHNE_LABEL}“, die Laufzeit wechselt; bekommen: ${befunde.join(" | ")}`);
  assert.ok(befunde.some((befund) => befund.startsWith(BRAUCHT_JA)), `erwartet: „${BRAUCHT_JA} …“, die Laufzeit wechselt; bekommen: ${befunde.join(" | ")}`);
}

async function istNichtFrei(aenderung, basisDateien) {
  const befunde = await lauf(aenderung, basisDateien);
  const verlangtJa = befunde.includes(OHNE_LABEL) || befunde.some((befund) => /Antonios Ja/.test(befund));
  assert.ok(verlangtJa, `erwartet: ein Befund, der Antonios Ja verlangt, die Version ist nicht lesbar; bekommen: ${befunde.join(" | ")}`);
}

function workflow(...jobs) {
  return `name: probe\n\non:\n  pull_request:\n\njobs:\n${jobs.join("\n")}`;
}

function jobMit(id, kopfZeilen, ...schritte) {
  return `  ${id}:\n    runs-on: ubuntu-latest\n${kopfZeilen}    steps:\n${schritte.join("\n")}`;
}

function job(id, ...schritte) {
  return jobMit(id, "", ...schritte);
}

function matrixJob(id, liste) {
  const kopfZeilen = `    strategy:\n      matrix:\n        node-version: ${liste}\n`;
  return jobMit(id, kopfZeilen, setupNode("${{ matrix.node-version }}"));
}

function npmCi() {
  return `      - name: Node und npm ci\n        uses: ${NODE_NPM_CI}\n        with:\n          web: "false"\n`;
}

function npmCiMit(version) {
  return `      - name: Node und npm ci\n        uses: ${NODE_NPM_CI}\n        with:\n          node-version: ${version}\n          web: "false"\n`;
}

function setupNode(version) {
  return `      - name: Node\n        uses: ${SETUP_NODE}\n        with:\n          node-version: ${version}\n`;
}

function testlauf() {
  return "      - name: Tests\n        run: npm test\n";
}

function render(...zusatz) {
  return ["services:", "  - type: web", "    name: hermes", "    envVars:", "      - key: TELNYX_API_BASE", '        value: "https://api.telnyx.com"', ...zusatz, ""].join("\n");
}

function nodeVersionInRender(wertZeile) {
  return ["      - key: NODE_VERSION", `        ${wertZeile}`];
}

function ersetzeWoertlich(text, alt, neu) {
  assert.ok(text.includes(alt), "der zu ersetzende Block steht im Text");
  return text.replace(alt, () => neu);
}

function jobBlock(text, id) {
  const start = text.indexOf(`\n  ${id}:\n`) + 1;
  const ende = text.slice(start + 1).search(/\n {2}\S/);
  return text.slice(start, start + 1 + ende + 1);
}

const ANDERER_JOB = job("semgrep", setupNode(22));

test("Kriterium 1: die Nachstellung von #7340 an den echten Workflows nennt keine Node-Hauptversion", async () => {
  const vorprobe = jobBlock(ECHTE_CI, "vorprobe-node26");
  assert.match(vorprobe, /node-version: "26"/);
  const melden = [
    "  vorprobe-melden:",
    "    name: Vorprobe melden",
    "    needs: vorprobe-node26",
    "    if: failure()",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - name: Node 22",
    `        uses: ${ECHTES_SETUP_NODE}`,
    "        with:",
    "          node-version: 22",
    "",
    "      - name: Melden",
    "        run: node tools/mutation-laeufe.mjs vorprobe-melden",
    "",
  ].join("\n");
  await istFrei({
    [CI]: [ECHTE_CI, ECHTE_CI.replace(vorprobe, "")],
    [NODE_ERKENNUNG]: [ECHTE_NODE_ERKENNUNG, `${ECHTE_NODE_ERKENNUNG}\n${vorprobe}${melden}`],
  });
});

test("Kriterium 2: ein Probe-Job ohne Laufzeit-Version geht von 26 auf 27 und bleibt frei", async () => {
  await istFrei({ [CI]: [workflow(job("tests", npmCi()), job("probe", npmCiMit('"26"'))), workflow(job("tests", npmCi()), job("probe", npmCiMit('"27"')))] });
});

test("Kriterium 3: ein neuer Job nur mit 24 bleibt frei", async () => {
  await istFrei({ [CI]: [workflow(job("tests", npmCi()), ANDERER_JOB), workflow(job("tests", npmCi()), ANDERER_JOB, job("probe24", setupNode('"24"')))] });
});

test("Kriterium 3: ein neuer Matrix-Job mit 24 und 26 bleibt frei", async () => {
  await istFrei({ [CI]: [workflow(job("tests", npmCi()), ANDERER_JOB), workflow(job("tests", npmCi()), ANDERER_JOB, matrixJob("probe", "[24, 26]"))] });
});

test("Kriterium 8: ein Job verliert seine einzige node-version 22 und hat danach keine Stelle mehr, das bleibt frei", async () => {
  await istFrei({ [CI]: [workflow(job("tests", npmCi()), job("werkzeug", setupNode(22), testlauf())), workflow(job("tests", npmCi()), job("werkzeug", testlauf()))] });
});

test("Kriterium 9: ein Job nur mit Laufzeit-Stellen bekommt einen weiteren Schritt node-npm-ci ohne Version, das bleibt frei", async () => {
  await istFrei({ [CI]: [workflow(job("tests", npmCi()), ANDERER_JOB), workflow(job("tests", npmCi(), npmCi()), ANDERER_JOB)] });
});

test("Kriterium 10: NODE_VERSION gleich der Laufzeit in render.yaml bleibt frei", async () => {
  await istFrei({ "render.yaml": [render(), render(...nodeVersionInRender('value: "22.23.5"'))] });
});

test("Kriterium 10: eine neue .node-version mit 22 bleibt frei", async () => {
  await istFrei({ ".node-version": [undefined, "22\n"] });
});

test("Kriterium 11: render.yaml ändert nur andere envVars, das bleibt frei", async () => {
  await istFrei({ "render.yaml": [render(), render("      - key: ELEVENLABS_PLAY_TTS_ENABLED", '        value: "false"')] });
});

test("Kriterium 3a: ein bestehender Job mit Matrix [22] wird [22, 24] und braucht Antonios Ja", async () => {
  await brauchtBeideBefunde({ [CI]: [workflow(matrixJob("tests", "[22]")), workflow(matrixJob("tests", "[22, 24]"))] });
});

test("Kriterium 3b: ein bestehender Job mit Matrix [22] wird [24] und braucht Antonios Ja", async () => {
  await brauchtBeideBefunde({ [CI]: [workflow(matrixJob("tests", "[22]")), workflow(matrixJob("tests", "[24]"))] });
});

test("Kriterium 4: ein Job geht von node-version 22 auf 24, der andere bleibt auf 22, das braucht Antonios Ja", async () => {
  await brauchtBeideBefunde({ [CI]: [workflow(job("tests", setupNode(22)), ANDERER_JOB), workflow(job("tests", setupNode(24)), ANDERER_JOB)] });
});

test("Kriterium 4a: ein Schritt node-npm-ci ohne Version bekommt 24 in ci.yml und braucht Antonios Ja", async () => {
  await brauchtBeideBefunde({ [CI]: [workflow(job("tests", npmCi()), ANDERER_JOB), workflow(job("tests", npmCiMit('"24"')), ANDERER_JOB)] });
});

test("Kriterium 4a: ein Schritt node-npm-ci ohne Version bekommt 24 in staging.yml ohne ausdrückliche 22 und braucht Antonios Ja", async () => {
  await brauchtBeideBefunde({ [STAGING]: [workflow(job("entscheiden", npmCi()), job("staging", npmCi())), workflow(job("entscheiden", npmCi()), job("staging", npmCiMit('"24"')))] });
});

test("Kriterium 4b: der Testjob bekommt 26 und die Vorprobe mit 26 fällt weg, das braucht Antonios Ja", async () => {
  await brauchtBeideBefunde({ [CI]: [workflow(job("tests", npmCi()), job("vorprobe-node26", npmCiMit('"26"'))), workflow(job("tests", npmCiMit('"26"')))] });
});

test("Kriterium 4c: ein Job über die Vorgabe wird aus ci.yml gelöscht und in einer neuen Datei mit 24 angelegt, das braucht Antonios Ja", async () => {
  await brauchtBeideBefunde({
    [CI]: [workflow(job("tests", npmCi()), ANDERER_JOB), workflow(ANDERER_JOB)],
    ".github/workflows/tests.yml": [undefined, workflow(job("tests", npmCiMit('"24"')))],
  });
});

test("Kriterium 4c: ein Job mit ausdrücklicher 22 wird aus ci.yml gelöscht und in einer neuen Datei mit 24 angelegt, das braucht Antonios Ja", async () => {
  await brauchtBeideBefunde({
    [CI]: [workflow(job("tests", setupNode(22)), ANDERER_JOB), workflow(ANDERER_JOB)],
    ".github/workflows/tests.yml": [undefined, workflow(job("tests", setupNode('"24"')))],
  });
});

test("Kriterium 4d: ein neuer Job mit 22 in einer anderen Datei gleicht den Wechsel des Testjobs auf 24 nicht aus", async () => {
  await brauchtBeideBefunde({
    [CI]: [workflow(job("tests", npmCi()), ANDERER_JOB), workflow(job("tests", npmCiMit('"24"')), ANDERER_JOB)],
    ".github/workflows/polster.yml": [undefined, workflow(job("polster", setupNode(22)))],
  });
});

test("Kriterium 4d: ein zusätzlicher Schritt mit 22 im selben Job gleicht den Wechsel auf 24 nicht aus", async () => {
  await brauchtBeideBefunde({ [CI]: [workflow(job("tests", npmCi()), ANDERER_JOB), workflow(job("tests", npmCiMit('"24"'), setupNode(22)), ANDERER_JOB)] });
});

test("Kriterium 4d: ein neuer Schritt node-npm-ci ohne Version gleicht den Wechsel auf 24 nicht aus", async () => {
  await brauchtBeideBefunde({ [CI]: [workflow(job("tests", npmCi()), ANDERER_JOB), workflow(job("tests", npmCiMit('"24"'), npmCi()), ANDERER_JOB)] });
});

test("Kriterium 4e: with mit node-version 24 vor dem uses von node-npm-ci braucht Antonios Ja", async () => {
  const umgestellt = `      - name: Node und npm ci\n        with:\n          node-version: "24"\n        uses: ${NODE_NPM_CI}\n`;
  await brauchtBeideBefunde({ [CI]: [workflow(job("tests", npmCi()), ANDERER_JOB), workflow(job("tests", umgestellt), ANDERER_JOB)] });
});

test("Kriterium 4f: node-npm-ci bekommt node-version aus einem Matrix-Ausdruck und ist nicht frei", async () => {
  await istNichtFrei({ [CI]: [workflow(job("tests", npmCi()), ANDERER_JOB), workflow(job("tests", npmCiMit("${{ matrix.node }}")), ANDERER_JOB)] });
});

test("Kriterium 4g: node-version 22 wird ein Ausdruck aus env und ist nicht frei", async () => {
  await istNichtFrei({ [CI]: [workflow(job("tests", setupNode(22)), ANDERER_JOB), workflow(job("tests", setupNode("${{ env.NODE }}")), ANDERER_JOB)] });
});

test("Kriterium 4h: ein Kommentar mit node-version 22 gleicht den Wechsel auf 24 nicht aus", async () => {
  const kommentar = "      # node-version: 22\n";
  await brauchtBeideBefunde({ [CI]: [workflow(job("tests", setupNode(22)), ANDERER_JOB), workflow(job("tests", kommentar + setupNode(24)), ANDERER_JOB)] });
});

test("Kriterium 4h: ein run-Text mit node-version 22 gleicht den Wechsel auf 24 nicht aus", async () => {
  const ausgabe = '      - name: Echo\n        run: echo "node-version: 22"\n';
  await brauchtBeideBefunde({ [CI]: [workflow(job("tests", setupNode(22)), ANDERER_JOB), workflow(job("tests", setupNode(24), ausgabe), ANDERER_JOB)] });
});

test("Kriterium 4i: ein Job mit Matrix [22, 24] wird [24] und braucht Antonios Ja", async () => {
  await brauchtBeideBefunde({ [CI]: [workflow(matrixJob("tests", "[22, 24]"), ANDERER_JOB), workflow(matrixJob("tests", "[24]"), ANDERER_JOB)] });
});

test("Kriterium 4j: ein Job verliert seinen Schritt mit 22 und läuft nur noch auf 24, das braucht Antonios Ja", async () => {
  await brauchtBeideBefunde({ [CI]: [workflow(job("tests", setupNode(22), setupNode('"24"')), ANDERER_JOB), workflow(job("tests", setupNode('"24"')), ANDERER_JOB)] });
});

test("Kriterium 4j: ein Job verliert seinen Schritt node-npm-ci ohne Version und läuft nur noch auf 24, das braucht Antonios Ja", async () => {
  await brauchtBeideBefunde({ [CI]: [workflow(job("tests", npmCi(), setupNode('"24"')), ANDERER_JOB), workflow(job("tests", setupNode('"24"')), ANDERER_JOB)] });
});

test("Kriterium 4k: ein env-Wert mit node-version 22 gleicht den Verlust des Schritts mit 22 nicht aus", async () => {
  const polster = '      - name: Text\n        env:\n          X: "node-version: 22"\n        run: echo "$X"\n';
  await brauchtBeideBefunde({ [CI]: [workflow(job("tests", setupNode(22), setupNode('"24"')), ANDERER_JOB), workflow(job("tests", setupNode('"24"'), polster), ANDERER_JOB)] });
});

test("Kriterium 4k: eine Zeile node-version 22 in einem script-Block gleicht den Verlust des Schritts mit 22 nicht aus", async () => {
  const polster = `      - name: Skript\n        uses: actions/github-script@${"9".repeat(40)}\n        with:\n          script: |\n            node-version: 22\n`;
  await brauchtBeideBefunde({ [CI]: [workflow(job("tests", setupNode(22), setupNode('"24"')), ANDERER_JOB), workflow(job("tests", setupNode('"24"'), polster), ANDERER_JOB)] });
});

test("Kriterium 4k: eine Zeile node-version 22 in einem mehrzeiligen String in Anführungszeichen gleicht den Verlust des Schritts mit 22 nicht aus", async () => {
  const polster = '      - name: Echo\n        run: "echo a\n          node-version: 22\n          b"\n';
  await brauchtBeideBefunde({ [CI]: [workflow(job("tests", setupNode(22), setupNode('"24"')), ANDERER_JOB), workflow(job("tests", setupNode('"24"'), polster), ANDERER_JOB)] });
});

test("Kriterium 4l: die Kurzform with mit node-version 24 in einer Zeile braucht Antonios Ja", async () => {
  const kurz = `      - name: Node und npm ci\n        uses: ${NODE_NPM_CI}\n        with: { node-version: "24" }\n`;
  await brauchtBeideBefunde({ [CI]: [workflow(job("tests", npmCi()), ANDERER_JOB), workflow(job("tests", kurz), ANDERER_JOB)] });
});

test("Kriterium 4m: die Zeile node-version in node-npm-ci wird ein anderer Ausdruck und ist nicht frei", async () => {
  const umgebaut = ECHTE_AKTION.replace("node-version: ${{ inputs.node-version }}", "node-version: ${{ inputs.version }}");
  assert.notEqual(umgebaut, ECHTE_AKTION);
  await istNichtFrei({ [AKTION_PFAD]: [ECHTE_AKTION, umgebaut] });
});

test("Kriterium 4n: ein Alias with *n24 im Testjob braucht Antonios Ja", async () => {
  const probe = job("probe24", `      - name: Node 24\n        uses: ${NODE_NPM_CI}\n        with: &n24\n          node-version: "24"\n`);
  const alias = `      - name: Node und npm ci\n        uses: ${NODE_NPM_CI}\n        with: *n24\n`;
  await brauchtBeideBefunde({ [CI]: [workflow(job("tests", npmCi()), ANDERER_JOB), workflow(probe, job("tests", alias), ANDERER_JOB)] });
});

test("Kriterium 4n: ein Merge-Schlüssel mit *n24 im Testjob braucht Antonios Ja", async () => {
  const probe = job("probe24", `      - name: Node 24\n        uses: ${NODE_NPM_CI}\n        with: &n24\n          node-version: "24"\n`);
  const merge = `      - name: Node und npm ci\n        uses: ${NODE_NPM_CI}\n        with:\n          <<: *n24\n`;
  await brauchtBeideBefunde({ [CI]: [workflow(job("tests", npmCi()), ANDERER_JOB), workflow(probe, job("tests", merge), ANDERER_JOB)] });
});

test("Kriterium 4o: der ganze Schritt mit 24 als Alias im Testjob braucht Antonios Ja", async () => {
  const probe = job("probe24", `      - &schritt\n        name: Node 24\n        uses: ${NODE_NPM_CI}\n        with:\n          node-version: "24"\n`);
  await brauchtBeideBefunde({ [CI]: [workflow(job("tests", npmCi()), ANDERER_JOB), workflow(probe, job("tests", "      - *schritt\n"), ANDERER_JOB)] });
});

test("Kriterium 4p: ein Job mit Id in Anführungszeichen geht von 22 auf 24 und braucht Antonios Ja", async () => {
  await brauchtBeideBefunde({ [CI]: [workflow(job('"tests"', setupNode(22)), ANDERER_JOB), workflow(job('"tests"', setupNode(24)), ANDERER_JOB)] });
});

test("Kriterium 4q: im echten ci.yml bekommt der Testjob node-npm-ci mit 24 und braucht Antonios Ja", async () => {
  const testjob = jobBlock(ECHTE_CI, "tests");
  const umgestellt = testjob.replace(`uses: ${NODE_NPM_CI}\n        with:\n`, `uses: ${NODE_NPM_CI}\n        with:\n          node-version: "24"\n`);
  assert.notEqual(umgestellt, testjob);
  await brauchtBeideBefunde({ [CI]: [ECHTE_CI, ersetzeWoertlich(ECHTE_CI, testjob, umgestellt)] });
});

test("Kriterium 5: die Vorgabe von node-npm-ci geht von 22 auf 24 und braucht Antonios Ja", async () => {
  await brauchtBeideBefunde({ [AKTION_PFAD]: [ECHTE_AKTION, ECHTE_AKTION.replace('default: "22"', 'default: "24"')] });
});

test("Kriterium 6: .nvmrc geht von 22.23.5 auf 24.1.0 und braucht Antonios Ja", async () => {
  await brauchtBeideBefunde({ ".nvmrc": [LAUFZEIT_NVMRC, "24.1.0\n"] });
});

test("Kriterium 6: engines.node geht von 22.23.5 auf 24.1 und braucht Antonios Ja", async () => {
  await brauchtBeideBefunde({ "package.json": ['{"engines":{"node":">=22.23.5 <27"}}', '{"engines":{"node":">=24.1 <27"}}'] });
});

test("Kriterium 6a: eine neue .node-version mit 24 neben .nvmrc 22.23.5 braucht Antonios Ja", async () => {
  await brauchtBeideBefunde({ ".node-version": [undefined, "24\n"] });
});

test("Kriterium 6b: eine bestehende .node-version geht von 22 auf 24 und braucht Antonios Ja", async () => {
  await brauchtBeideBefunde({ ".node-version": ["22\n", "24\n"] });
});

test("Kriterium 6c: render.yaml bekommt NODE_VERSION 24 und braucht Antonios Ja", async () => {
  await brauchtBeideBefunde({ "render.yaml": [render(), render(...nodeVersionInRender('value: "24"'))] });
});

test("Kriterium 6d: NODE_VERSION in render.yaml geht von 22 auf 24 und braucht Antonios Ja", async () => {
  await brauchtBeideBefunde({ "render.yaml": [render(...nodeVersionInRender('value: "22"')), render(...nodeVersionInRender('value: "24"'))] });
});

test("Kriterium 6e: render.yaml bekommt NODE_VERSION ohne lesbaren Wert und ist nicht frei", async () => {
  await istNichtFrei({ "render.yaml": [render(), render(...nodeVersionInRender("sync: false"))] });
});

test("Kriterium 7: ohne .nvmrc auf der Basis braucht 26 auf 27 in einem Workflow Antonios Ja", async () => {
  const ohneNvmrc = { [AKTION_PFAD]: ECHTE_AKTION };
  await brauchtBeideBefunde({ [CI]: [workflow(job("probe", setupNode(26))), workflow(job("probe", setupNode(27)))] }, ohneNvmrc);
});

test("Kriterium 7: mit unlesbarer .nvmrc braucht 26 auf 27 in einem Workflow Antonios Ja", async () => {
  const unlesbar = { ".nvmrc": "lts/*\n", [AKTION_PFAD]: ECHTE_AKTION };
  await brauchtBeideBefunde({ [CI]: [workflow(job("probe", setupNode(26))), workflow(job("probe", setupNode(27)))] }, unlesbar);
});

test("Kriterium 8a: ein Job verliert seine einzige 22 und läuft danach in container node:24, das ist nicht frei", async () => {
  await istNichtFrei({ [CI]: [workflow(job("tests", npmCi()), job("werkzeug", setupNode(22), testlauf())), workflow(job("tests", npmCi()), jobMit("werkzeug", "    container: node:24\n", testlauf()))] });
});

test("Kriterium 8a: ein Job verliert seine einzige 22 und liest die Version aus node-version-file, das ist nicht frei", async () => {
  const ausDatei = `      - name: Node\n        uses: ${SETUP_NODE}\n        with:\n          node-version-file: .node-version\n`;
  await istNichtFrei({ [CI]: [workflow(job("tests", npmCi()), job("werkzeug", setupNode(22), testlauf())), workflow(job("tests", npmCi()), job("werkzeug", ausDatei, testlauf()))] });
});

test("Kriterium 8a: ein Job verliert seine einzige 22 und nutzt setup-node ohne node-version, das ist nicht frei", async () => {
  const ohneVersion = `      - name: Node\n        uses: ${SETUP_NODE}\n`;
  await istNichtFrei({ [CI]: [workflow(job("tests", npmCi()), job("werkzeug", setupNode(22), testlauf())), workflow(job("tests", npmCi()), job("werkzeug", ohneVersion, testlauf()))] });
});

function testjobAufVorprobeVersion() {
  const testjob = jobBlock(ECHTE_CI, "tests");
  const umgestellt = testjob.replace(`uses: ${NODE_NPM_CI}\n        with:\n`, `uses: ${NODE_NPM_CI}\n        with:\n          node-version: "26"\n`);
  assert.notEqual(umgestellt, testjob);
  return ersetzeWoertlich(ECHTE_CI, testjob, umgestellt);
}

function testjobIdInAnfuehrungszeichen(text) {
  const gequotet = text.replace("\n  tests:\n", '\n  "tests":\n');
  assert.notEqual(gequotet, text);
  return gequotet;
}

function ankerVorJobs(text) {
  const mitAnker = text.replace("\njobs:\n", "\nx-anker: &a 1\n\njobs:\n");
  assert.notEqual(mitAnker, text);
  return mitAnker;
}

function ohneVorprobe(text) {
  return text.replace(jobBlock(text, "vorprobe-node26"), "");
}

test("Kontrolle zu den Fällen mit nicht sicher lesbarem YAML: im echten ci.yml bekommt der Testjob die 26 der Vorprobe und braucht Antonios Ja", async () => {
  await brauchtBeideBefunde({ [CI]: [ECHTE_CI, testjobAufVorprobeVersion()] });
});

test("Rückfall fail-closed: die Testjob-Id in Anführungszeichen verdeckt den Wechsel des Testjobs auf die 26 der Vorprobe nicht", async () => {
  await brauchtBeideBefunde({ [CI]: [ECHTE_CI, testjobIdInAnfuehrungszeichen(testjobAufVorprobeVersion())] });
});

test("Rückfall fail-closed: ein Anker vor jobs verdeckt den Wechsel des Testjobs auf die 26 der Vorprobe nicht", async () => {
  await brauchtBeideBefunde({ [CI]: [ECHTE_CI, ankerVorJobs(testjobAufVorprobeVersion())] });
});

test("Rückfall fail-closed: Kriterium 4b mit Testjob-Id in Anführungszeichen braucht Antonios Ja", async () => {
  await brauchtBeideBefunde({ [CI]: [ECHTE_CI, ohneVorprobe(testjobIdInAnfuehrungszeichen(testjobAufVorprobeVersion()))] });
});

test("Rückfall fail-closed: Kriterium 4b mit Anker vor jobs braucht Antonios Ja", async () => {
  await brauchtBeideBefunde({ [CI]: [ECHTE_CI, ohneVorprobe(ankerVorJobs(testjobAufVorprobeVersion()))] });
});

function flowJob(id, schritte) {
  return `  ${id}:\n    runs-on: ubuntu-latest\n    steps: ${schritte}\n`;
}

const BASIS_TESTJOB_UND_VORPROBE = workflow(job("tests", npmCi()), job("vorprobe", npmCiMit('"26"')), ANDERER_JOB);

test("Rückfall fail-closed: ein Anker in einer Flow-Liste und sein Alias in der Schrittliste des Testjobs verdecken den Wechsel auf die 26 der Vorprobe nicht", async () => {
  const vorprobe = flowJob("vorprobe", `[&s {uses: ${NODE_NPM_CI}, with: {node-version: "26"}}]`);
  const tests = flowJob("tests", "[*s, {run: npm test}]");
  await istNichtFrei({ [CI]: [BASIS_TESTJOB_UND_VORPROBE, workflow(vorprobe, tests, ANDERER_JOB)] });
});

test("Rückfall fail-closed: ein Alias in der Kurzform with des Testjobs auf einen Anker in einer Flow-Liste verdeckt den Wechsel auf 26 nicht", async () => {
  const vorprobe = jobMit("vorprobe", "    strategy:\n      matrix:\n        probe: [&v 26]\n", npmCiMit('"26"'));
  const alias = `      - name: Node und npm ci\n        uses: ${NODE_NPM_CI}\n        with: {node-version: *v}\n`;
  await istNichtFrei({ [CI]: [BASIS_TESTJOB_UND_VORPROBE, workflow(vorprobe, job("tests", alias), ANDERER_JOB)] });
});

test("Rückfall fail-closed: ein Alias in der Kurzform with des Testjobs auf einen Anker in einer Flow-Abbildung verdeckt den Wechsel auf 26 nicht", async () => {
  const vorprobe = jobMit("vorprobe", '    env: {PROBE: &v "26"}\n', npmCiMit('"26"'));
  const alias = `      - name: Node und npm ci\n        uses: ${NODE_NPM_CI}\n        with: {node-version: *v}\n`;
  await istNichtFrei({ [CI]: [BASIS_TESTJOB_UND_VORPROBE, workflow(vorprobe, job("tests", alias), ANDERER_JOB)] });
});

test("Rückfall fail-closed: ein Apostroph in einem Wert ohne Anführungszeichen versteckt Anker und Alias nicht, der Wechsel des Testjobs auf 26 braucht Antonios Ja", async () => {
  const vorprobe = flowJob("vorprobe", `[{name: it's}, &s {uses: ${NODE_NPM_CI}, with: {node-version: "26"}}, {name: 'b'}]`);
  const tests = flowJob("tests", "[{name: it's}, *s, {name: 'b'}]");
  await istNichtFrei({ [CI]: [BASIS_TESTJOB_UND_VORPROBE, workflow(vorprobe, tests, ANDERER_JOB)] });
});

test("Rückfall fail-closed: ein doppeltes Anführungszeichen mitten in einem Wert ohne Anführungszeichen versteckt Anker und Alias nicht, der Wechsel des Testjobs auf 26 braucht Antonios Ja", async () => {
  const vorprobe = flowJob("vorprobe", `[{name: a"b}, &s {uses: ${NODE_NPM_CI}, with: {node-version: "26"}}, {name: "c"}]`);
  const tests = flowJob("tests", '[{name: a"b}, *s, {name: "c"}]');
  await istNichtFrei({ [CI]: [BASIS_TESTJOB_UND_VORPROBE, workflow(vorprobe, tests, ANDERER_JOB)] });
});

test("Kriterium 4s: ein Tag in einem Element der Flow-Liste des Testjobs verdeckt den Wechsel von 22 auf 26 nicht", async () => {
  await brauchtBeideBefunde({ [CI]: [workflow(matrixJob("tests", "[22]"), ANDERER_JOB), workflow(matrixJob("tests", "[!!str 26]"), ANDERER_JOB)] });
});

test("Gegenprobe ohne Rückfall: Ausrufezeichen und Vergleich im if-Ausdruck und Globs in Anführungszeichen lassen den Probe-Job von 26 auf 27 frei", async () => {
  const kopf = "    if: ${{ !cancelled() && github.actor != 'a' }}\n";
  const ausloeser = "name: probe\n\non:\n  push:\n    paths: ['src/**', \"test/**\"]\n\njobs:\n";
  const datei = (version) => ausloeser + [jobMit("tests", kopf, npmCi()), jobMit("probe", kopf, npmCiMit(version))].join("\n");
  await istFrei({ [CI]: [datei('"26"'), datei('"27"')] });
});

function vorprobeAufVorgabe(text) {
  const vorprobe = jobBlock(text, "vorprobe-node26");
  const ohneVersion = vorprobe.replace(`uses: ${NODE_NPM_CI}\n        with:\n          node-version: "26"\n`, `uses: ${NODE_NPM_CI}\n        with:\n`);
  assert.notEqual(ohneVersion, vorprobe);
  return ersetzeWoertlich(text, vorprobe, ohneVersion);
}

function tauschTestjobUndVorprobe() {
  return vorprobeAufVorgabe(testjobAufVorprobeVersion());
}

test("Kriterium 4u, Kontrolle: Testjob auf 26 und Vorprobe auf die Vorgabe 22 getauscht braucht Antonios Ja", async () => {
  await brauchtBeideBefunde({ [CI]: [ECHTE_CI, tauschTestjobUndVorprobe()] });
});

test("Kriterium 4u: ein Anker vor jobs verdeckt den Tausch von Testjob auf 26 und Vorprobe auf die Vorgabe 22 nicht", async () => {
  await istNichtFrei({ [CI]: [ECHTE_CI, ankerVorJobs(tauschTestjobUndVorprobe())] });
});

test("Kriterium 4u: die Testjob-Id in Anführungszeichen verdeckt den Tausch von Testjob auf 26 und Vorprobe auf die Vorgabe 22 nicht", async () => {
  await istNichtFrei({ [CI]: [ECHTE_CI, testjobIdInAnfuehrungszeichen(tauschTestjobUndVorprobe())] });
});

test("Kriterium 4u, Gegenprobe: eine Datei mit Anker bleibt gleich, eine andere Datei ohne Node-Bezug ändert sich, das bleibt frei", async () => {
  const mitAnker = ankerVorJobs(ECHTE_CI);
  await istFrei({
    [CI]: [mitAnker, mitAnker],
    "render.yaml": [render(), render("      - key: ELEVENLABS_PLAY_TTS_ENABLED", '        value: "false"')],
  });
});

test("Kriterium 4u, Gegenprobe: in einer Datei mit Anker kommt nur eine Kommentarzeile dazu, das bleibt frei", async () => {
  const mitAnker = ankerVorJobs(ECHTE_CI);
  const mitKommentar = mitAnker.replace("\njobs:\n", "\n# nur ein Hinweis\njobs:\n");
  assert.notEqual(mitKommentar, mitAnker);
  await istFrei({ [CI]: [mitAnker, mitKommentar] });
});
