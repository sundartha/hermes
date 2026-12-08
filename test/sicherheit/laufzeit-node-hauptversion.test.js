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

const PROBE_JOB = "vorprobe-node26";
const MELDE_JOB = "vorprobe-melden";

function ganzerJob(text, id) {
  const treffer = text.match(new RegExp(`^  ${id}:\\n[\\s\\S]*?(?=^  \\S|(?![\\s\\S]))`, "m"));
  assert.ok(treffer, `${id} soll in ${NODE_ERKENNUNG} stehen`);
  return treffer[0];
}

function probeAusWochenlauf() {
  assert.ok(ECHTE_NODE_ERKENNUNG.includes(`\n  ${PROBE_JOB}:\n`), `${PROBE_JOB} soll in ${NODE_ERKENNUNG} stehen`);
  return ganzerJob(ECHTE_NODE_ERKENNUNG, PROBE_JOB);
}

function ciVorDemUmzug() {
  assert.ok(!ECHTE_CI.includes(`\n  ${PROBE_JOB}:\n`), `${PROBE_JOB} soll nicht mehr in ${CI} stehen`);
  return `${ECHTE_CI.replace(/\n*$/, "\n\n")}${probeAusWochenlauf()}`;
}

function wochenlaufVorDemUmzug() {
  const ohneProbe = ersetzeWoertlich(ECHTE_NODE_ERKENNUNG, probeAusWochenlauf(), "");
  assert.ok(ohneProbe.includes(`\n  ${MELDE_JOB}:\n`), `${MELDE_JOB} soll in ${NODE_ERKENNUNG} stehen`);
  return ersetzeWoertlich(ohneProbe, ganzerJob(ohneProbe, MELDE_JOB), "");
}

test("Kriterium 1: der Umzug der Probe von ci.yml nach node-erkennung.yml an den echten Workflows nennt keine Node-Hauptversion", async () => {
  await istFrei({
    [CI]: [ciVorDemUmzug(), ECHTE_CI],
    [NODE_ERKENNUNG]: [wochenlaufVorDemUmzug(), ECHTE_NODE_ERKENNUNG],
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

function vorprobeAufVorgabe(text) {
  assert.ok(text.includes(`\n  ${PROBE_JOB}:\n`), `${PROBE_JOB} soll in ${NODE_ERKENNUNG} stehen`);
  const vorprobe = ganzerJob(text, PROBE_JOB);
  const ohneVersion = vorprobe.replace(`uses: ${NODE_NPM_CI}\n        with:\n          node-version: "26"\n`, `uses: ${NODE_NPM_CI}\n        with:\n`);
  assert.notEqual(ohneVersion, vorprobe);
  return ersetzeWoertlich(text, vorprobe, ohneVersion);
}

function tauschUeberBeideDateien(ciKopf) {
  return {
    [CI]: [ECHTE_CI, ciKopf],
    [NODE_ERKENNUNG]: [ECHTE_NODE_ERKENNUNG, vorprobeAufVorgabe(ECHTE_NODE_ERKENNUNG)],
  };
}

test("Kriterium 4u, Kontrolle: Testjob in ci.yml auf 26 und Vorprobe in node-erkennung.yml auf die Vorgabe 22 getauscht braucht Antonios Ja", async () => {
  await brauchtBeideBefunde(tauschUeberBeideDateien(testjobAufVorprobeVersion()));
});

test("Kriterium 4u: ein Anker vor jobs verdeckt den Tausch von Testjob auf 26 und Vorprobe auf die Vorgabe 22 über beide Dateien nicht", async () => {
  await istNichtFrei(tauschUeberBeideDateien(ankerVorJobs(testjobAufVorprobeVersion())));
});

test("Kriterium 4u: die Testjob-Id in Anführungszeichen verdeckt den Tausch von Testjob auf 26 und Vorprobe auf die Vorgabe 22 über beide Dateien nicht", async () => {
  await istNichtFrei(tauschUeberBeideDateien(testjobIdInAnfuehrungszeichen(testjobAufVorprobeVersion())));
});

test("Kriterium 12: eine Datei mit Anker bleibt gleich, eine andere Datei ohne Node-Bezug ändert sich, das bleibt frei", async () => {
  const mitAnker = ankerVorJobs(ECHTE_CI);
  await istFrei({
    [CI]: [mitAnker, mitAnker],
    "render.yaml": [render(), render("      - key: ELEVENLABS_PLAY_TTS_ENABLED", '        value: "false"')],
  });
});

test("Kriterium 12: in einer Datei mit Anker kommt nur eine Kommentarzeile dazu, das bleibt frei", async () => {
  const mitAnker = ankerVorJobs(ECHTE_CI);
  const mitKommentar = mitAnker.replace("\njobs:\n", "\n# nur ein Hinweis\njobs:\n");
  assert.notEqual(mitKommentar, mitAnker);
  await istFrei({ [CI]: [mitAnker, mitKommentar] });
});

const EINRICHTEN = "./.github/actions/einrichten";
const EINRICHTEN_PFAD = ".github/actions/einrichten/action.yml";
const CHROMIUM_PFAD = ".github/actions/chromium/action.yml";
const TESTS_NEU = ".github/workflows/tests-neu.yml";
const ECHTE_CHROMIUM = readFileSync(join(WURZEL, CHROMIUM_PFAD), "utf8");
const NPM_CI_IM_TESTJOB = `      - name: Node 22 und npm ci\n        uses: ${NODE_NPM_CI}\n        with:\n          web: "false"\n`;
const SETUP_NODE_IN_AKTION = `    - name: Node einrichten\n      uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020\n      with:\n        node-version: \${{ inputs.node-version }}\n`;

function aktion(...schritte) {
  return `name: Einrichten\ndescription: Richtet die Umgebung ein.\nruns:\n  using: composite\n  steps:\n${schritte.join("\n")}`;
}

function aktionsSchritt(zeilen) {
  return `    - name: Schritt\n${zeilen.map((zeile) => `      ${zeile}\n`).join("")}`;
}

const AKTION_SETUP_NODE_24 = aktionsSchritt([`uses: ${SETUP_NODE}`, "with:", '  node-version: "24"']);
const NEUE_EINRICHTEN_AKTION_24 = aktion(AKTION_SETUP_NODE_24);

function einrichtenSchritt() {
  return `      - name: Einrichten\n        uses: ${EINRICHTEN}\n`;
}

function testjobSchrittErsetzt(ersatz) {
  const testjob = jobBlock(ECHTE_CI, "tests");
  return ersetzeWoertlich(ECHTE_CI, testjob, ersetzeWoertlich(testjob, NPM_CI_IM_TESTJOB, ersatz));
}

function testjobAlsAufruf(zusatz) {
  return ersetzeWoertlich(ECHTE_CI, jobBlock(ECHTE_CI, "tests"), `  tests:\n    uses: ./.github/workflows/tests-neu.yml\n${zusatz}\n`);
}

const NEUER_TESTWORKFLOW_24 = `name: tests-neu\n\non:\n  workflow_call:\n\njobs:\n${job("tests", setupNode('"24"'), testlauf())}`;

test("Kriterium 13: ein neuer Job ohne Laufzeit-Stelle ruft eine im selben PR neue lokale Action auf, das bleibt frei", async () => {
  await istFrei({
    [CI]: [workflow(job("tests", npmCi()), ANDERER_JOB), workflow(job("tests", npmCi()), ANDERER_JOB, job("probe", einrichtenSchritt(), testlauf()))],
    [EINRICHTEN_PFAD]: [undefined, NEUE_EINRICHTEN_AKTION_24],
  });
});

test("Kriterium 14: die Action chromium bekommt einen weiteren shell-Schritt ohne Node-Bezug, das bleibt frei", async () => {
  const mehr = `${ECHTE_CHROMIUM}\n${aktionsSchritt(["shell: bash", "run: echo fertig"])}`;
  await istFrei({ [CHROMIUM_PFAD]: [ECHTE_CHROMIUM, mehr] });
});

test("Kriterium 14: die Action chromium ändert nur einen run-Text, das bleibt frei", async () => {
  await istFrei({ [CHROMIUM_PFAD]: [ECHTE_CHROMIUM, ersetzeWoertlich(ECHTE_CHROMIUM, "unzip -q", "unzip -qo")] });
});

test("Kriterium 4v: der Testjob ruft statt node-npm-ci eine neue lokale Action mit 24 auf und ist nicht frei", async () => {
  await istNichtFrei({ [CI]: [ECHTE_CI, testjobSchrittErsetzt(einrichtenSchritt())], [EINRICHTEN_PFAD]: [undefined, NEUE_EINRICHTEN_AKTION_24] });
});

test("Kriterium 4v: ein Polster-Schritt mit 22 vor der neuen lokalen Action mit 24 im Testjob gleicht nichts aus", async () => {
  await istNichtFrei({ [CI]: [ECHTE_CI, testjobSchrittErsetzt(setupNode(22) + einrichtenSchritt())], [EINRICHTEN_PFAD]: [undefined, NEUE_EINRICHTEN_AKTION_24] });
});

test("Kriterium 4w: der Testjob wird ein Aufruf eines neuen lokalen Workflows mit 24 und ist nicht frei", async () => {
  await istNichtFrei({ [CI]: [ECHTE_CI, testjobAlsAufruf("")], [TESTS_NEU]: [undefined, NEUER_TESTWORKFLOW_24] });
});

test("Kriterium 4w: node-version 22 am Aufruf des neuen lokalen Workflows mit 24 gleicht nichts aus", async () => {
  await istNichtFrei({ [CI]: [ECHTE_CI, testjobAlsAufruf("    with:\n      node-version: 22\n")], [TESTS_NEU]: [undefined, NEUER_TESTWORKFLOW_24] });
});

test("Kriterium 4m-a: node-npm-ci richtet Node ohne Version ein, die Vorgabe 22 bleibt stehen, das ist nicht frei", async () => {
  await istNichtFrei({ [AKTION_PFAD]: [ECHTE_AKTION, ersetzeWoertlich(ECHTE_AKTION, "        node-version: ${{ inputs.node-version }}\n", "")] });
});

test("Kriterium 4m-a: node-npm-ci liest die Version aus node-version-file, die Vorgabe 22 bleibt stehen, das ist nicht frei", async () => {
  await istNichtFrei({ [AKTION_PFAD]: [ECHTE_AKTION, ersetzeWoertlich(ECHTE_AKTION, "node-version: ${{ inputs.node-version }}", "node-version-file: .node-version")] });
});

test("Kriterium 4m-a: node-npm-ci ruft statt setup-node eine neue lokale Action mit 24 auf, das ist nicht frei", async () => {
  const umgebaut = ersetzeWoertlich(ECHTE_AKTION, SETUP_NODE_IN_AKTION, `    - name: Node einrichten\n      uses: ${EINRICHTEN}\n`);
  await istNichtFrei({ [AKTION_PFAD]: [ECHTE_AKTION, umgebaut], [EINRICHTEN_PFAD]: [undefined, NEUE_EINRICHTEN_AKTION_24] });
});

test("Kriterium 4m-b: die Action chromium bekommt setup-node mit 24 und ist nicht frei", async () => {
  await istNichtFrei({ [CHROMIUM_PFAD]: [ECHTE_CHROMIUM, `${ECHTE_CHROMIUM}\n${AKTION_SETUP_NODE_24}`] });
});

test("Kriterium 4m-b: die Action chromium bekommt setup-node ohne node-version und ist nicht frei", async () => {
  await istNichtFrei({ [CHROMIUM_PFAD]: [ECHTE_CHROMIUM, `${ECHTE_CHROMIUM}\n${aktionsSchritt([`uses: ${SETUP_NODE}`])}`] });
});

test("Kriterium 4m-b: die Action chromium bekommt einen Schritt mit image node:24 und ist nicht frei", async () => {
  const bild = aktionsSchritt([`uses: addnab/docker-run-action@${"7".repeat(40)}`, "with:", "  image: node:24", "  run: node --version"]);
  await istNichtFrei({ [CHROMIUM_PFAD]: [ECHTE_CHROMIUM, `${ECHTE_CHROMIUM}\n${bild}`] });
});

test("Kriterium 4m-b: die Action chromium ruft eine neue lokale Action mit 24 auf und ist nicht frei", async () => {
  await istNichtFrei({
    [CHROMIUM_PFAD]: [ECHTE_CHROMIUM, `${ECHTE_CHROMIUM}\n${aktionsSchritt([`uses: ${EINRICHTEN}`])}`],
    [EINRICHTEN_PFAD]: [undefined, NEUE_EINRICHTEN_AKTION_24],
  });
});

test("Kriterium 8a: ein Job verliert seine einzige 22 und ruft eine lokale Action auf, das ist nicht frei", async () => {
  await istNichtFrei({ [CI]: [workflow(job("tests", npmCi()), job("werkzeug", setupNode(22), testlauf())), workflow(job("tests", npmCi()), job("werkzeug", einrichtenSchritt(), testlauf()))] });
});
