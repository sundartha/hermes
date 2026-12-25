import { spawnSync } from "node:child_process";
import { createWriteStream, globSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { abdeckungVerdichten, ARBEITSORDNER_VARIABLE, gemeinsamerOrdner } from "../tools/abdeckung-zuordnung.mjs";
import { nimmLaufSperre, nimmSperreAuchFuerKindprozesse, schwerErlaubt, tiefe } from "../tools/schwerlauf/sperre.mjs";
import { gruppenlauf } from "./gemeinsam/testgruppe.mjs";
import { MELDEDATEI_VARIABLE } from "./gemeinsam/zeitgrenze-melden.mjs";
import { extraArgsFrom, parseNodeSummary } from "./i18n-catalog-run.mjs";

const require = createRequire(import.meta.url);

const MODE_REGRESSION = "regression";
const MODE_GATES = "gates";
const MODE_ABNAHME = "abnahme";
const MODES = [MODE_REGRESSION, MODE_GATES, MODE_ABNAHME];

const TEST_FILES_IN_DIRECTORY = "**/*.test.{js,ts}";
const TEST_GLOB = `test/${TEST_FILES_IN_DIRECTORY}`;
const WITHOUT_TOOL_TESTS_OPTION = "--ohne-werkzeugtests";
export const TOOL_TEST_DIRECTORY = "test/werkzeuge/";
export const TOOL_TEST_GLOB = `${TOOL_TEST_DIRECTORY}${TEST_FILES_IN_DIRECTORY}`;
const WITHOUT_SKIPS_OPTION = "--ohne-ueberspringen";
const CHROME_CHECK_OPTION = "--chrome-pruefen";
const CHROME_CHECK_MODE = "chrome-pruefen";
const OWN_OPTIONS = [WITHOUT_TOOL_TESTS_OPTION, WITHOUT_SKIPS_OPTION, CHROME_CHECK_OPTION];
const CHROME_FIXED_FILE = ".github/actions/chromium/fest.json";
const CHROME_INSTALL_DIRECTORY = "chrome-for-testing";
const CHROME_VERSION_TIMEOUT_MS = 30_000;
const NO_FILES_FOR_PATH = `${WITHOUT_TOOL_TESTS_OPTION}: keine Testdatei unter `;
const NO_FILES_WITHOUT_TOOL_TESTS = `${WITHOUT_TOOL_TESTS_OPTION}: keine Testdatei außerhalb von ${TOOL_TEST_DIRECTORY} ausgewählt.`;
const FIRST_FILE_ARGUMENT = 3;
const PATTERN_CHARACTERS = /[*?[{]/;
const MIGRATED_LIST = new URL("./abnahme-ausgewandert.json", import.meta.url);
const PROTOCOL_DIR = ".pruefung";
const SECOND_RUN_VARIABLE = "TESTS_ZWEITER_LAUF";
export const FAILURE_FILE_VARIABLE = "TESTFEHLER_DATEI";
const DURATION_FILE_VARIABLE = "TESTDAUER_DATEI";
const COVERAGE_FILE_VARIABLE = "TESTABDECKUNG_DATEI";
const BASE_VARIABLE = "BASIS";
const COVERAGE_PRELOAD = new URL("../tools/abdeckung-vorladen.mjs", import.meta.url);
const RESULT_REPORTER_MODULE = fileURLToPath(new URL("./gemeinsam/ergebnis-bericht.mjs", import.meta.url));
const WAITING_PRELOAD = new URL("./gemeinsam/zeitgrenze-melden.mjs", import.meta.url);
const WAITING_HEADING = "Worauf gewartet wurde:";
const FAILURE_FIELDS = ["error", "expected", "actual"];
const OPTION_PREFIX = "-";
const TIMEOUT_FAILURE_TYPE = "testTimeoutFailure";
const TIMEOUT_PREFIX = "Zeitgrenze überschritten (Datei hängt oder ist zu langsam): ";

const FILE_WRAPPER_LINE = /^# Subtest: \S*test\/\S+\.test\.[jt]s$/;
const EMPTY_PLAN_LINE = "1..0";
const CANCELLED_LINE = /^# cancelled (\d+)$/m;
const RESULT_LINE = /^( *)(not ok|ok) \d+ - (.*)$/;
const SUBTEST_LINE = /^( *)# Subtest: (.*)$/;
const PASSED_STATUS = "ok";
const TAP_DIRECTIVE = / # (?:SKIP|TODO)\b/i;
const TAP_ESCAPE = /\\([\\#])/g;
const YAML_KEY_LINE = /^([A-Za-z_]+):(?: (.*))?$/;
const YAML_BLOCK_MARKERS = new Set(["", "|", "|-", ">", ">-"]);
const YAML_NESTING = 2;
const LOCATION = /^(.*):(\d+):(\d+)$/;
const PARENT_FAILURE_TYPES = new Set(["subtestsFailed", "cancelledByParent"]);

const MAX_OUTPUT_LINES = 30;
const FRAME_LINES = 4;
const LINES_PER_FAILURE = 2;
const MAX_SHOWN_FAILURES = Math.floor((MAX_OUTPUT_LINES - FRAME_LINES) / LINES_PER_FAILURE);
const MAX_ERROR_LINES = 20;
const MAX_ERROR_LINE_LENGTH = 200;
const BARE_FAILURE_DETAIL = "test failed";
const COMMENT_PREFIX = "# ";
const SUBTEST_PREFIX = "# Subtest: ";
const MAX_DETAIL_LENGTH = 200;
const MS_PER_SECOND = 1000;
const SKIPPED_REASON_SEPARATOR = "; ";
const REPORTER_MODULE = fileURLToPath(new URL("./gemeinsam/uebersprungen-bericht.mjs", import.meta.url));
const DURATION_REPORTER_MODULE = fileURLToPath(new URL("./gemeinsam/dauer-bericht.mjs", import.meta.url));
const COUNT_FORMAT = new Intl.NumberFormat("de-DE");

const REASON_LINE = /\|\s*ROT WEIL:([^|]*)\|\s*FIX:([\s\S]*)$/;

function patternsFromPackageJson() {
  return require("../package.json").config;
}

export function patternFlagsFor(mode) {
  const { abnahmePattern, i18nCatalogPattern } = patternsFromPackageJson();
  switch (mode) {
    case MODE_GATES:
      return [`--test-name-pattern=${i18nCatalogPattern}`];
    case MODE_ABNAHME:
      return [`--test-name-pattern=${abnahmePattern}`];
    case MODE_REGRESSION:
      return [`--test-skip-pattern=${i18nCatalogPattern}`, `--test-skip-pattern=${abnahmePattern}`];
    default:
      throw new Error(`unbekannte Bank: ${mode}`);
  }
}

function phantomRuleFor(mode) {
  return mode === MODE_REGRESSION ? MODE_REGRESSION : MODE_GATES;
}

function countPhantomWrapperEntries(tapText, rule) {
  const lines = tapText.split("\n");
  return lines.filter(
    (line, index) =>
      FILE_WRAPPER_LINE.test(line) && (rule === MODE_GATES || lines[index - 1] === EMPTY_PLAN_LINE),
  ).length;
}

function cancelledCount(tapText) {
  const match = CANCELLED_LINE.exec(tapText);
  return match ? Number(match[1]) : 0;
}

function correctedCounts(tapText, mode) {
  const summary = parseNodeSummary(tapText);
  if (!summary) return null;
  const phantoms = countPhantomWrapperEntries(tapText, phantomRuleFor(mode));
  return {
    tests: summary.tests - phantoms,
    pass: summary.pass - phantoms,
    fail: summary.fail,
    cancelled: cancelledCount(tapText),
    phantoms,
  };
}

export function abnahmeScoreLine(tapText, migratedCount) {
  const counts = correctedCounts(tapText, MODE_ABNAHME);
  if (!counts) return null;
  const fulfilled = counts.pass + migratedCount;
  const criteria = counts.tests + migratedCount;
  return `${fulfilled} von ${criteria} Abnahmekriterien erfuellt`;
}

export function reasonOf(testName) {
  const match = testName.match(REASON_LINE);
  if (!match) return null;
  const [, rawWhy, rawFix] = match;
  const why = rawWhy.trim();
  const fix = rawFix.trim();
  return why && fix ? { why, fix } : null;
}

function migratedCriteriaCount() {
  return JSON.parse(readFileSync(MIGRATED_LIST, "utf8")).length;
}

function fileArguments(argv) {
  const separatorIndex = argv.indexOf("--");
  const end = separatorIndex === -1 ? argv.length : separatorIndex;
  return argv.slice(FIRST_FILE_ARGUMENT, end);
}

function testFilesFrom(argv) {
  const files = fileArguments(argv).filter((file) => !OWN_OPTIONS.includes(file));
  return files.length > 0 ? files : [TEST_GLOB];
}

function optionsAndPaths(files) {
  return {
    options: files.filter((file) => file.startsWith(OPTION_PREFIX)),
    paths: files.filter((file) => !file.startsWith(OPTION_PREFIX)),
  };
}

function testFilesIn(path) {
  const isDirectory = statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
  return globSync(isDirectory ? join(path, TEST_FILES_IN_DIRECTORY) : path);
}

function isToolTest(file) {
  return relative(process.cwd(), resolve(file)).startsWith(TOOL_TEST_DIRECTORY);
}

function withoutToolTests(files) {
  const { options, paths } = optionsAndPaths(files);
  const found = paths.map((path) => ({ path, testFiles: testFilesIn(path) }));
  const missing = found.filter(({ testFiles }) => testFiles.length === 0).map(({ path }) => path);
  if (missing.length > 0) return { error: `${NO_FILES_FOR_PATH}${missing.join(", ")}` };
  const selected = found.flatMap(({ testFiles }) => testFiles).filter((file) => !isToolTest(file));
  if (selected.length === 0) return { error: NO_FILES_WITHOUT_TOOL_TESTS };
  return { files: [...options, ...selected.sort()] };
}

function selectedFiles(argv, requested) {
  const skipsToolTests = fileArguments(argv).includes(WITHOUT_TOOL_TESTS_OPTION);
  return skipsToolTests ? withoutToolTests(requested) : { files: requested };
}

function realPathOrNull(path) {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

function reportedVersion(chromeBin) {
  const run = spawnSync(chromeBin, ["--version"], { encoding: "utf8", timeout: CHROME_VERSION_TIMEOUT_MS, killSignal: "SIGKILL" });
  if (run.error) return { failure: run.error.code === "ETIMEDOUT" ? `antwortet nicht innerhalb von ${CHROME_VERSION_TIMEOUT_MS} ms` : `startet nicht (${run.error.code})` };
  if (run.status !== 0) return { failure: `endet mit ${run.status ?? run.signal}` };
  return { output: run.stdout };
}

export function chromeProblem(environment = process.env) {
  const chromeBin = environment.CHROME_BIN;
  if (!chromeBin) return `${CHROME_CHECK_OPTION}: CHROME_BIN ist leer, das feste Chromium wurde nicht eingerichtet.`;
  const { version } = JSON.parse(readFileSync(CHROME_FIXED_FILE, "utf8"));
  const installed = realPathOrNull(join(environment.RUNNER_TEMP ?? "", CHROME_INSTALL_DIRECTORY));
  const browser = realPathOrNull(chromeBin);
  if (installed === null || browser === null || !browser.startsWith(`${installed}${sep}`)) {
    return `${CHROME_CHECK_OPTION}: CHROME_BIN (${chromeBin}) zeigt nicht auf das eingerichtete Chrome for Testing unter ${join(environment.RUNNER_TEMP ?? "", CHROME_INSTALL_DIRECTORY)}.`;
  }
  const exact = new RegExp(`(?<![\\d.])${version.replaceAll(".", "\\.")}(?![\\d.])`);
  const { output, failure } = reportedVersion(chromeBin);
  if (failure !== undefined) return `${CHROME_CHECK_OPTION}: CHROME_BIN (${chromeBin}) ${failure}.`;
  if (exact.test(output)) return null;
  return `${CHROME_CHECK_OPTION}: CHROME_BIN meldet nicht genau die feste Version ${version} (${CHROME_FIXED_FILE}).`;
}

function isPatternOrDirectory(file) {
  return PATTERN_CHARACTERS.test(file) || statSync(file, { throwIfNoEntry: false })?.isDirectory() === true;
}

function durationReporterArguments(target) {
  return target ? [`--test-reporter=${DURATION_REPORTER_MODULE}`, `--test-reporter-destination=${target}`] : [];
}

function resultReporterArguments(target) {
  return target ? [`--test-reporter=${RESULT_REPORTER_MODULE}`, `--test-reporter-destination=${target}`] : [];
}

function nodeTestArguments(mode, { extraArgs, files, skippedPath, resultPath }) {
  const { options, paths } = optionsAndPaths(files);
  const reporters = [
    "--test-reporter=tap",
    "--test-reporter-destination=stdout",
    `--test-reporter=${REPORTER_MODULE}`,
    `--test-reporter-destination=${skippedPath}`,
    ...durationReporterArguments(process.env[DURATION_FILE_VARIABLE]),
    ...resultReporterArguments(resultPath),
  ];
  return [`--import=${WAITING_PRELOAD.href}`, "--test", ...reporters, ...patternFlagsFor(mode), ...extraArgs, ...options, ...paths];
}

function readOrEmpty(path) {
  return readFileSync(path, { encoding: "utf8", flag: "a+" });
}

function readSkipped(path) {
  return readOrEmpty(path).split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function waitingSection(path) {
  const text = readOrEmpty(path).trimEnd();
  return text === "" ? "" : `${WAITING_HEADING}\n${text}\n`;
}

export function skippedLines(skipped) {
  const byFile = new Map();
  for (const { file, reason } of skipped) {
    const entry = byFile.get(file) ?? { count: 0, reasons: [] };
    entry.count += 1;
    if (!entry.reasons.includes(reason)) entry.reasons.push(reason);
    byFile.set(file, entry);
  }
  return [...byFile].map(
    ([file, { count, reasons }]) => `übersprungen: ${file} (${count}): ${reasons.join(SKIPPED_REASON_SEPARATOR)}`,
  );
}

function runNodeTest(
  mode,
  {
    extraArgs,
    files,
    protocolName = mode,
    environment,
    resultPath,
  },
) {
  mkdirSync(PROTOCOL_DIR, { recursive: true });
  const protocolPath = join(PROTOCOL_DIR, `${protocolName}.log`);
  const work = mkdtempSync(join(tmpdir(), "testlauf-"));
  const skippedPath = join(work, "uebersprungen");
  const waitingPath = join(work, "gewartet");
  const protocol = createWriteStream(protocolPath);
  return new Promise((resolve) => {
    const closeProtocol = (waiting) =>
      new Promise((closed) => {
        rmSync(work, { recursive: true, force: true });
        protocol.end(waiting === "" ? "" : `\n${waiting}`, closed);
      });
    const reportAbort = async () => {
      child.stdout.destroy();
      child.stderr.destroy();
      const waiting = waitingSection(waitingPath);
      process.stdout.write(waiting);
      await closeProtocol(waiting);
    };
    const { kind: child, ende: finished } = gruppenlauf(
      nodeTestArguments(mode, { extraArgs, files, skippedPath, resultPath }),
      { stdio: ["inherit", "pipe", "pipe"], env: { ...environment, [MELDEDATEI_VARIABLE]: waitingPath } },
      reportAbort,
    );
    let buffered = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffered += chunk;
      protocol.write(chunk);
    });
    child.stderr.pipe(protocol, { end: false });
    finished.then(async ({ code }) => {
      const skipped = readSkipped(skippedPath);
      const waiting = waitingSection(waitingPath);
      await closeProtocol(waiting);
      resolve({ code: code ?? 1, tapText: buffered, protocolPath, skipped, waiting });
    });
  });
}

function yamlFields(lines, start, indent) {
  const pad = " ".repeat(indent);
  const fields = {};
  if (lines[start] !== `${pad}---`) return fields;
  let current = null;
  for (let i = start + 1; i < lines.length && lines[i] !== `${pad}...`; i++) {
    const own = lines[i].slice(indent);
    const key = own.startsWith(" ") ? null : YAML_KEY_LINE.exec(own);
    if (key) {
      current = { inline: key[2] ?? "", block: [] };
      fields[key[1]] = current;
    } else {
      current?.block.push(own.slice(YAML_NESTING));
    }
  }
  return fields;
}

function scalarOf(field) {
  if (!field || field.block.length > 0 || YAML_BLOCK_MARKERS.has(field.inline)) return null;
  const text = field.inline;
  const quoted = text.length > 1 && text.startsWith("'") && text.endsWith("'");
  return quoted ? text.slice(1, -1).replaceAll("''", "'") : text;
}

function messageOf(field) {
  const firstBlockLine = field?.block.find((line) => line.trim() !== "");
  return scalarOf(field) ?? firstBlockLine?.trim() ?? "ohne Meldung";
}

function moreErrorLines(field) {
  if (!field || scalarOf(field) !== null) return [];
  const filled = field.block.map((line) => line.trim()).filter((line) => line !== "");
  const more = filled.slice(1, MAX_ERROR_LINES);
  return more.map((line) => `    ${line.slice(0, MAX_ERROR_LINE_LENGTH)}`);
}

function detailOf(fields) {
  const expected = scalarOf(fields.expected);
  const actual = scalarOf(fields.actual);
  const comparison =
    expected !== null && actual !== null ? ` (erwartet ${expected}, erhalten ${actual})` : "";
  const prefix = scalarOf(fields.failureType) === TIMEOUT_FAILURE_TYPE ? TIMEOUT_PREFIX : "";
  return `${prefix}${messageOf(fields.error)}${comparison}`.slice(0, MAX_DETAIL_LENGTH);
}

function fullTextOf(field) {
  const inline = YAML_BLOCK_MARKERS.has(field.inline) ? [] : [field.inline];
  return [...inline, ...field.block].join("\n");
}

function fullMessageOf(fields) {
  return FAILURE_FIELDS.filter((key) => fields[key]).map((key) => fullTextOf(fields[key])).join("\n");
}

function locationOf(fields) {
  const match = LOCATION.exec(scalarOf(fields.location) ?? "");
  if (!match) return "ohne Fundstelle";
  const [, file, line, column] = match;
  return `${relative(process.cwd(), file)}:${line}:${column}`;
}

function unescapeTap(text) {
  return text.replaceAll(TAP_ESCAPE, "$1");
}

function openSubtest(open, match) {
  const indent = match[1].length;
  while (open.length > 0 && open.at(-1).indent >= indent) open.pop();
  open.push({ indent, name: unescapeTap(match[2]) });
}

export function resultsIn(tapText) {
  const lines = tapText.split("\n");
  const open = [];
  return lines.flatMap((line, index) => {
    const subtest = SUBTEST_LINE.exec(line);
    if (subtest) openSubtest(open, subtest);
    const match = RESULT_LINE.exec(line);
    if (!match) return [];
    const [, indent, status, text] = match;
    const directive = TAP_DIRECTIVE.exec(text);
    const name = unescapeTap(directive === null ? text : text.slice(0, directive.index));
    const parents = open.filter((entry) => entry.indent < indent.length).map((entry) => entry.name);
    const fields = yamlFields(lines, index + 1, indent.length + YAML_NESTING);
    return [
      {
        name,
        path: [...parents, name],
        passed: directive === null && status === PASSED_STATUS,
        failed: directive === null && status !== PASSED_STATUS,
        location: locationOf(fields),
        detail: detailOf(fields),
        moreLines: moreErrorLines(fields.error),
        message: fullMessageOf(fields),
        type: scalarOf(fields.type),
        failureType: scalarOf(fields.failureType),
        timedOut: scalarOf(fields.failureType) === TIMEOUT_FAILURE_TYPE,
      },
    ];
  });
}

export function failuresIn(tapText) {
  return resultsIn(tapText).filter(
    ({ failed, failureType }) => failed && !PARENT_FAILURE_TYPES.has(failureType),
  );
}

function errorTailLines(tapText, name) {
  const lines = tapText.split("\n");
  const end = lines.indexOf(`${SUBTEST_PREFIX}${name}`);
  let start = end;
  while (start > 0 && lines[start - 1].startsWith(COMMENT_PREFIX)) start--;
  const own = lines.slice(start, end).filter((line) => line.trim() !== "#");
  const tail = own
    .slice(-MAX_ERROR_LINES)
    .map((line) => `    ${line.slice(COMMENT_PREFIX.length, MAX_ERROR_LINE_LENGTH + COMMENT_PREFIX.length)}`);
  return tail.length > 0 ? ["  Ausgabe der Datei (letzte Zeilen):", ...tail] : [];
}

function failureLines(failures, tapText = "") {
  const shown = failures.slice(0, MAX_SHOWN_FAILURES);
  const hidden = failures.length - shown.length;
  const more = hidden > 0 ? [`… und ${hidden} weitere rote Tests`] : [];
  const listed = shown.flatMap(({ name, location, detail, moreLines }) => [
    `✗ ${name} (${location})`,
    `  ${detail}`,
    ...moreLines,
    ...(detail === BARE_FAILURE_DETAIL ? errorTailLines(tapText, name) : []),
  ]);
  return [...listed, ...more];
}

function summaryLine(counts, elapsedMs, skippedCount) {
  const red = counts.fail + counts.cancelled;
  const seconds = Math.round(elapsedMs / MS_PER_SECOND);
  const skipped = `${COUNT_FORMAT.format(skippedCount)} übersprungen`;
  return `${COUNT_FORMAT.format(counts.pass)} bestanden, ${COUNT_FORMAT.format(red)} rot, ${seconds} s, ${skipped}`;
}

function printReport(mode, { code, tapText, protocolPath, skipped, waiting }, elapsedMs) {
  const counts = correctedCounts(tapText, mode);
  const head = counts
    ? summaryLine(counts, elapsedMs, skipped.length)
    : `Testlauf ohne Ergebnis abgebrochen (Exit ${code})`;
  const green = code === 0 && counts !== null;
  const details = green ? [] : [...failureLines(failuresIn(tapText), tapText), ...(waiting ? [waiting.trimEnd()] : []), `Protokoll: ${protocolPath}`];
  for (const line of [head, ...skippedLines(skipped), ...details]) console.log(line);
}

function writeResult(mode, tapText, recovered) {
  const resultPath = join(PROTOCOL_DIR, `${mode}.json`);
  rmSync(resultPath, { force: true });
  const counts = correctedCounts(tapText, mode);
  if (counts) writeFileSync(resultPath, JSON.stringify({ bestanden: counts.pass + recovered }));
}

function writeFailureMessages(tapText) {
  const target = process.env[FAILURE_FILE_VARIABLE];
  if (!target) return;
  writeFileSync(target, JSON.stringify(failuresIn(tapText).map(({ message }) => message)));
}

function environmentWithout(names, environment = process.env) {
  return Object.fromEntries(Object.entries(environment).filter(([name]) => !names.includes(name)));
}

function prepareCoverage() {
  const target = process.env[COVERAGE_FILE_VARIABLE];
  if (!target) return null;
  const work = mkdtempSync(join(tmpdir(), "abdeckung-"));
  const options = `${process.env.NODE_OPTIONS ?? ""} --import=${COVERAGE_PRELOAD.href}`.trim();
  const environment = { NODE_OPTIONS: options, [ARBEITSORDNER_VARIABLE]: work, NODE_V8_COVERAGE: gemeinsamerOrdner(work) };
  return { target, work, resultPath: join(work, "ergebnis.json"), environment };
}

function condenseCoverage({ target, work, resultPath }) {
  try {
    const results = JSON.parse(readFileSync(resultPath, "utf8"));
    abdeckungVerdichten({ arbeit: work, ergebnisse: results, basis: process.env[BASE_VARIABLE], ziel: target });
  } catch (error) {
    console.error(`Abdeckung nicht geschrieben: ${error.message}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function testEnvironmentFor(coverage) {
  const hidden = [SECOND_RUN_VARIABLE, FAILURE_FILE_VARIABLE, DURATION_FILE_VARIABLE, COVERAGE_FILE_VARIABLE, ...(coverage ? [BASE_VARIABLE] : [])];
  return { ...environmentWithout(hidden), ...coverage?.environment };
}

function printAbnahmeScore(tapText) {
  const line = abnahmeScoreLine(tapText, migratedCriteriaCount());
  console.log(line ?? "# Abnahme-Bahn abgebrochen - keine belastbare Zahl");
}

function exitOnProblem(problem, endsOk = true) {
  if (problem !== null) console.error(problem);
  if (problem !== null || endsOk) process.exit(problem === null ? 0 : 1);
}

function finish(mode, run, { elapsedMs, withoutSkips }) {
  printReport(mode, run, elapsedMs);
  writeFailureMessages(run.tapText);
  writeResult(mode, run.tapText, 0);
  if (mode === MODE_ABNAHME) printAbnahmeScore(run.tapText);
  const skippedRed = withoutSkips && run.skipped.length > 0;
  if (skippedRed) console.error(`${WITHOUT_SKIPS_OPTION}: ${run.skipped.length} Tests übersprungen, das ist rot.`);
  process.exit(skippedRed && run.code === 0 ? 1 : run.code);
}

function takeLocalLock() {
  if (schwerErlaubt() || tiefe() !== 0) return;
  const sperre = nimmLaufSperre(PROTOCOL_DIR);
  if (sperre.genommen) return;
  console.error(`Ein lokaler Testlauf läuft schon (PID ${sperre.pid}, Sperre ${PROTOCOL_DIR}/lauf.pid): höchstens ein Lauf je Worktree, warte bis er endet.`);
  process.exit(1);
}

async function main() {
  const mode = process.argv[2];
  if (mode === CHROME_CHECK_MODE) exitOnProblem(chromeProblem());
  if (!MODES.includes(mode)) {
    console.error(
      `Nutzung: node test/testbaenke-run.mjs <${MODES.join("|")}> [${WITHOUT_TOOL_TESTS_OPTION}] [<Testdatei> ...] [-- <node --test-Flags>]`,
    );
    process.exit(1);
  }
  const wanted = (option) => fileArguments(process.argv).includes(option);
  if (wanted(CHROME_CHECK_OPTION)) exitOnProblem(chromeProblem(), false);
  const requested = testFilesFrom(process.argv);
  const { files, error } = selectedFiles(process.argv, requested);
  if (error !== undefined) {
    console.error(error);
    process.exit(1);
  }
  if (requested.some(isPatternOrDirectory)) {
    nimmSperreAuchFuerKindprozesse(`npm test (${mode}, Muster, Ordner oder ganze Suite)`);
  }
  takeLocalLock();
  const coverage = prepareCoverage();
  const testEnvironment = testEnvironmentFor(coverage);
  const startedAt = Date.now();
  const run = await runNodeTest(mode, { extraArgs: extraArgsFrom(process.argv), files, environment: testEnvironment, resultPath: coverage?.resultPath });
  if (coverage) condenseCoverage(coverage);
  finish(mode, run, { elapsedMs: Date.now() - startedAt, withoutSkips: wanted(WITHOUT_SKIPS_OPTION) });
}

const isMainModule = import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMainModule) {
  main();
}
