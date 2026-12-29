import assert from "node:assert/strict";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { gestreuteDauern, gleichzeitigeDateien, verteilungFuer } from "../helpers/testverteilung.js";
import {
  AUFRUF_EINGABEN,
  EREIGNISSE,
  GRUEN,
  laeuft,
  laufendeSchritte,
  runnerUmgebung,
  textMitAusdruecken,
  workflow,
} from "../helpers/workflow-ausdruck.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const WORKFLOW = workflow("ci.yml");
const AUSWAHL = "widget-auswahl";
const BROWSER = "widget-browser";
const HOECHSTENS_TEILE = 5;
const HERMES = {};
const ZEITGRENZE = { timeout: 120_000 };
const UPLOAD = "actions/upload-artifact@";
const WIDGET_EREIGNISSE = ["pull_request", "merge_group", "schedule"];

function job(name) {
  const eintrag = WORKFLOW.jobs[name];
  assert.ok(eintrag, `Job ${name} fehlt in ci.yml`);
  return eintrag;
}

function widgetDateien(anzahl) {
  return Array.from(
    { length: anzahl },
    (_, index) => `test/gemeinsam/widget-probe-${String(index + 1).padStart(2, "0")}.test.js`,
  );
}

function ausfuehrbar(pfad, inhalt) {
  writeFileSync(pfad, inhalt);
  chmodSync(pfad, 0o755);
}

function probeOrdner(auswahl) {
  const ordner = mkdtempSync(join(tmpdir(), "widget-auswahl-"));
  const bin = join(ordner, "bin");
  const arbeit = join(ordner, "arbeit");
  const runnerTemp = join(ordner, "runner-temp");
  for (const pfad of [bin, join(arbeit, "tools"), runnerTemp]) mkdirSync(pfad, { recursive: true });
  const protokoll = join(ordner, "aufrufe.jsonl");
  writeFileSync(protokoll, "");
  cpSync(resolve(WURZEL, "tools"), join(arbeit, "tools"), { recursive: true });
  writeFileSync(
    join(arbeit, "tools/pruefen.mjs"),
    `import { appendFileSync } from "node:fs";
export const SZENARIO_ORDNER = "test/szenario/";
export const TESTDATEI = /\\.test\\.[cm]?[jt]s$/;
if (process.argv[1]?.endsWith("pruefen.mjs")) {
  appendFileSync(${JSON.stringify(protokoll)}, JSON.stringify({ werkzeug: "pruefen", argumente: process.argv.slice(2) }) + "\\n");
  console.log(JSON.stringify(${JSON.stringify(auswahl)}, null, 2));
}
`,
  );
  copyFileSync(
    resolve(WURZEL, "tools/testverteilung.mjs"),
    join(arbeit, "tools/testverteilung-echt.mjs"),
  );
  writeFileSync(
    join(arbeit, "tools/testverteilung.mjs"),
    `import { appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
appendFileSync(${JSON.stringify(protokoll)}, JSON.stringify({ werkzeug: "testverteilung", argumente: process.argv.slice(2) }) + "\\n");
const echt = fileURLToPath(new URL("./testverteilung-echt.mjs", import.meta.url));
const lauf = spawnSync(process.execPath, [echt, ...process.argv.slice(2)], { stdio: "inherit" });
process.exitCode = lauf.status ?? 1;
`,
  );
  return { ordner, bin, arbeit, runnerTemp, protokoll };
}

function aufrufe(protokoll) {
  return readFileSync(protokoll, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((zeile) => JSON.parse(zeile));
}

function ausgabenLesen(datei) {
  if (!existsSync(datei)) return {};
  const zeilen = readFileSync(datei, "utf8").split("\n");
  const ausgaben = {};
  for (let index = 0; index < zeilen.length; index += 1) {
    const mehrzeilig = /^([\w-]+)<<(.+)$/.exec(zeilen[index]);
    if (mehrzeilig) {
      const ende = zeilen.indexOf(mehrzeilig[2], index + 1);
      ausgaben[mehrzeilig[1]] = zeilen.slice(index + 1, ende).join("\n");
      index = ende;
      continue;
    }
    const einfach = /^([\w-]+)=(.*)$/.exec(zeilen[index]);
    if (einfach) ausgaben[einfach[1]] = einfach[2];
  }
  return ausgaben;
}

function umgebungFuer(schritt, jobName, kontext) {
  const ebenen = [WORKFLOW.env ?? {}, job(jobName).env ?? {}, schritt.env ?? {}];
  return Object.fromEntries(
    ebenen
      .flatMap((ebene) => Object.entries(ebene))
      .map(([name, wert]) => [name, textMitAusdruecken(wert, kontext)]),
  );
}

function bash(name, skript, { cwd, umgebung }) {
  return skriptLauf(name, ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", skript], { cwd, env: umgebung });
}

const NUR_REMOTE = /\b(?:gh|curl)\b/;
const WERKZEUG_SCHRITT = /tools\/(?:pruefen|testverteilung)\.mjs|\bgh\b/;

async function auswahlSchrittLaufen(schritt, { probe, ereignis, kontext, nummer }) {
  const ausgabeDatei = join(probe.ordner, `ausgabe-${nummer}`);
  const umgebung = runnerUmgebung({
    ...umgebungFuer(schritt, AUSWAHL, kontext),
    PATH: `${probe.bin}:${process.env.PATH}`,
    RUNNER_TEMP: probe.runnerTemp,
    GITHUB_OUTPUT: ausgabeDatei,
    GITHUB_ENV: join(probe.ordner, "github-env"),
    GITHUB_STEP_SUMMARY: join(probe.ordner, "summary"),
    GITHUB_REPOSITORY: "sundartha/hermes",
    BASIS: ereignis === "schedule" ? "" : "basis-sha",
  });
  const { status, ausgabe } = await bash(schritt.name, schritt.run, { cwd: probe.arbeit, umgebung });
  const gruen =
    status === 0 || (schritt["continue-on-error"] === true && NUR_REMOTE.test(schritt.run));
  assert.ok(
    gruen,
    `Schritt „${schritt.name}“ der Widget-Auswahl ist bei ${ereignis} rot:\n${ausgabe}`,
  );
  return {
    ausgabe: `${schritt.name}: ${ausgabe}`,
    ergebnis: {
      outputs: ausgabenLesen(ausgabeDatei),
      outcome: status === 0 ? "success" : "failure",
    },
  };
}

async function auswahlLaufen(ereignis, auswahl, { ghSkript = "exit 1\n" } = {}) {
  const probe = probeOrdner(auswahl);
  try {
    ausfuehrbar(join(probe.bin, "gh"), `#!/usr/bin/env bash\n${ghSkript}`);
    const steps = {};
    const kontext = { github: EREIGNISSE[ereignis], inputs: HERMES, steps };
    const protokolle = [];
    const werkzeugSchritte = (job(AUSWAHL).steps ?? []).filter(
      (schritt) => typeof schritt.run === "string" && WERKZEUG_SCHRITT.test(schritt.run),
    );
    for (const schritt of werkzeugSchritte) {
      if (!laeuft(schritt.if, kontext)) continue;
      const { ausgabe, ergebnis } = await auswahlSchrittLaufen(schritt, {
        probe,
        ereignis,
        kontext,
        nummer: protokolle.length,
      });
      protokolle.push(ausgabe);
      if (schritt.id !== undefined) steps[schritt.id] = ergebnis;
    }
    const ausgaben = Object.fromEntries(
      Object.entries(job(AUSWAHL).outputs ?? {}).map(([name, wert]) => [
        name,
        textMitAusdruecken(wert, kontext),
      ]),
    );
    return { ausgaben, aufrufe: aufrufe(probe.protokoll), protokoll: protokolle.join("\n") };
  } finally {
    rmSync(probe.ordner, { recursive: true, force: true });
  }
}

function teileAus(ausgaben) {
  for (const name of ["betroffen", "teile", "anzahl", "verteilung"])
    assert.ok(
      ausgaben[name] !== undefined && ausgaben[name] !== "",
      `Die Widget-Auswahl gibt ${name} aus, erhalten: ${JSON.stringify(ausgaben)}`,
    );
  return {
    betroffen: ausgaben.betroffen,
    teile: JSON.parse(ausgaben.teile),
    anzahl: Number(ausgaben.anzahl),
    verteilung: JSON.parse(ausgaben.verteilung),
  };
}

test("Die Widget-Auswahl läuft je CI-Lauf genau einmal bei PR, Merge-Schlange und Tageslauf, nie bei push oder im Aufruf, und die Widget-Browsertests warten auf sie", () => {
  const auswahl = job(AUSWAHL);
  assert.equal(auswahl.name, "Widget-Auswahl", "Der Job heißt Widget-Auswahl");
  assert.equal(
    auswahl.strategy,
    undefined,
    "Die Widget-Auswahl ist keine Matrix, sie läuft je Lauf einmal",
  );
  for (const [name, github] of Object.entries(EREIGNISSE)) {
    const erwartet = WIDGET_EREIGNISSE.includes(name);
    assert.equal(
      laeuft(auswahl.if, { github, inputs: HERMES }),
      erwartet,
      `Die Widget-Auswahl läuft bei ${name} ${erwartet ? "" : "nicht"}`,
    );
    if (name === "pull_request" || name === "merge_group")
      assert.equal(
        laeuft(auswahl.if, { github, inputs: AUFRUF_EINGABEN }),
        false,
        `Im Aufruf (hermes_ref) läuft bei ${name} keine Widget-Auswahl`,
      );
  }
  assert.deepEqual(
    [job(BROWSER).needs].flat(),
    [AUSWAHL],
    "Die Widget-Browsertests warten auf die Widget-Auswahl und bekommen von ihr die Dateien",
  );
  assert.doesNotMatch(
    JSON.stringify(job(BROWSER).steps),
    /pruefen\.mjs widget-browser/,
    "Die Widget-Browsertests rechnen die Auswahl nicht noch einmal selbst",
  );
});

for (const ereignis of WIDGET_EREIGNISSE) {
  test(`Ist die Änderung betroffen (${ereignis}), verteilt die Widget-Auswahl genau die ausgewählten Dateien auf höchstens ${HOECHSTENS_TEILE} Teile, jede genau einmal`, ZEITGRENZE, async () => {
    for (const anzahlDateien of [25, 7, 1]) {
      const dateien = widgetDateien(anzahlDateien);
      const {
        ausgaben,
        aufrufe: gerufen,
        protokoll,
      } = await auswahlLaufen(ereignis, { betroffen: true, dateien });
      const { betroffen, teile, anzahl, verteilung } = teileAus(ausgaben);
      assert.equal(betroffen, "true", `betroffen=true bei ${anzahlDateien} Dateien`);
      const vereinigt = verteilung.flat();
      assert.deepEqual(
        [...vereinigt].sort(),
        [...dateien].sort(),
        `Die Teile enthalten zusammen genau die ${anzahlDateien} Dateien der Auswahl, jede genau einmal:\n${protokoll}`,
      );
      assert.ok(
        verteilung.length <= HOECHSTENS_TEILE,
        `Höchstens ${HOECHSTENS_TEILE} Teile, erhalten ${verteilung.length}`,
      );
      assert.equal(
        verteilung.length,
        Math.min(HOECHSTENS_TEILE, anzahlDateien),
        `${anzahlDateien} Dateien laufen auf ${Math.min(HOECHSTENS_TEILE, anzahlDateien)} gleichzeitigen Teilen`,
      );
      assert.ok(
        verteilung.every((teil) => teil.length > 0),
        "Kein Teil eines betroffenen Laufs ist leer",
      );
      assert.deepEqual(
        teile,
        verteilung.map((_, index) => index + 1),
        "teile nummeriert die Teile 1..n",
      );
      assert.equal(anzahl, verteilung.length, "anzahl ist die Zahl der Teile");
      const auswahlAufrufe = gerufen.filter((aufruf) => aufruf.werkzeug === "pruefen");
      assert.equal(auswahlAufrufe.length, 1, "Die Auswahl wird einmal gerechnet");
      const [argumente] = auswahlAufrufe.map((aufruf) => aufruf.argumente);
      if (ereignis === "schedule")
        assert.deepEqual(
          argumente,
          ["widget-browser", "--alle"],
          "Der Tageslauf nimmt alle Widget-Browserdateien",
        );
      else
        assert.deepEqual(
          argumente,
          ["widget-browser", "--basis", "basis-sha"],
          `Bei ${ereignis} vergleicht die Auswahl gegen die Basis`,
        );
    }
  });
}

test("Ist die Änderung nicht betroffen, gibt die Widget-Auswahl genau einen leeren Teil aus und verteilt nie ohne Dateien", ZEITGRENZE, async () => {
  for (const ereignis of ["pull_request", "merge_group"]) {
    const { ausgaben, aufrufe: gerufen } = await auswahlLaufen(ereignis, {
      betroffen: false,
      dateien: [],
    });
    assert.deepEqual(
      teileAus(ausgaben),
      { betroffen: "false", teile: [1], anzahl: 1, verteilung: [[]] },
      `Nicht betroffen bei ${ereignis}: betroffen=false, teile=[1], anzahl=1, verteilung=[[]]`,
    );
    for (const aufruf of gerufen.filter((eintrag) => eintrag.werkzeug === "testverteilung")) {
      const dateien = aufruf.argumente.filter((argument) => /\.test\.[cm]?[jt]s$/.test(argument));
      assert.ok(
        dateien.length > 0,
        `testverteilung.mjs ohne Dateien nimmt den ganzen Testbestand: ${aufruf.argumente.join(" ")}`,
      );
    }
  }
});

function ghMitDauern(dauern) {
  return `set -e
if [ "$1" = "api" ]; then echo 4711; exit 0; fi
if [ "$1" = "run" ] && [ "$2" = "download" ]; then
  ziel=""
  while [ $# -gt 0 ]; do if [ "$1" = "-D" ] || [ "$1" = "--dir" ]; then ziel="$2"; fi; shift; done
  mkdir -p "$ziel/widget-dauer-1"
  echo '${JSON.stringify(dauern)}' > "$ziel/widget-dauer-1/dauer-1.json"
  exit 0
fi
exit 1
`;
}

test("Die Widget-Auswahl holt die Dauern widget-dauer-* aus dem letzten erfolgreichen Lauf der Merge-Schlange und verteilt nach ihnen", ZEITGRENZE, async () => {
  const dateien = widgetDateien(10);
  const [lang] = dateien;
  const dauern = Object.fromEntries(dateien.map((datei) => [datei, datei === lang ? 100000 : 10]));
  const { ausgaben } = await auswahlLaufen("merge_group", { betroffen: true, dateien }, { ghSkript: ghMitDauern(dauern) });
  const { verteilung } = teileAus(ausgaben);
  const teilMitLanger = verteilung.find((teil) => teil.includes(lang));
  assert.deepEqual(
    teilMitLanger,
    [lang],
    `Die lange Datei aus widget-dauer-* läuft allein in einem Teil, die Dauern werden also genutzt: ${JSON.stringify(verteilung)}`,
  );
});

test("Fehlen die Dauern des letzten Laufs, verteilt die Widget-Auswahl mit Warnung und gleichen Gewichten, ohne rot zu werden", ZEITGRENZE, async () => {
  const dateien = widgetDateien(10);
  const { ausgaben, protokoll } = await auswahlLaufen(
    "merge_group",
    { betroffen: true, dateien },
    { ghSkript: "echo 'HTTP 404' >&2\nexit 1\n" },
  );
  const { verteilung } = teileAus(ausgaben);
  assert.deepEqual(
    verteilung.flat().sort(),
    [...dateien].sort(),
    "Auch ohne Dauern laufen alle Dateien genau einmal",
  );
  assert.equal(
    verteilung.length,
    HOECHSTENS_TEILE,
    `Ohne Dauern zählt jede Datei gleich, ${dateien.length} Dateien auf ${HOECHSTENS_TEILE} Teile`,
  );
  assert.match(protokoll, /::warning::/, "Fehlende Dauern ergeben eine Warnung");
  const abruf = (job(AUSWAHL).steps ?? []).find((schritt) => /\bgh\b/.test(schritt.run ?? ""));
  assert.ok(abruf, "Ein Schritt der Widget-Auswahl ruft die Dauern mit gh ab");
  assert.match(abruf.run, /merge_group/, "Die Dauern kommen aus einem Lauf der Merge-Schlange");
  assert.match(abruf.run, /status=success/, "Die Dauern kommen aus einem erfolgreichen Lauf");
  assert.match(
    abruf.run,
    /widget-dauer-\*/,
    "Die Widget-Auswahl lädt nur die Artefakte widget-dauer-*",
  );
  assert.doesNotMatch(
    abruf.run,
    /testlauf-/,
    "Die Widget-Auswahl nimmt nicht die Dauern der tests-Teile",
  );
});

function browserKontext(verteilung, index) {
  const betroffen = verteilung.flat().length > 0 ? "true" : "false";
  return {
    github: EREIGNISSE.pull_request,
    inputs: HERMES,
    needs: {
      [AUSWAHL]: {
        result: "success",
        outputs: {
          betroffen,
          teile: JSON.stringify(verteilung.map((_, nummer) => nummer + 1)),
          anzahl: String(verteilung.length),
          verteilung: JSON.stringify(verteilung),
        },
      },
    },
    matrix: { teil: index + 1 },
    strategy: { "job-index": index, "job-total": verteilung.length },
    steps: {},
  };
}

function testSchritt() {
  const schritt = (job(BROWSER).steps ?? []).find((eintrag) =>
    /\bnpm test\b/.test(eintrag.run ?? ""),
  );
  assert.ok(schritt, "Ein Schritt der Widget-Browsertests startet npm test");
  return schritt;
}

async function teilStarten(verteilung, index) {
  const kontext = browserKontext(verteilung, index);
  const ordner = mkdtempSync(join(tmpdir(), "widget-teil-"));
  try {
    const bin = join(ordner, "bin");
    mkdirSync(bin);
    const protokoll = join(ordner, "npm-aufrufe");
    ausfuehrbar(
      join(bin, "npm"),
      `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > ${JSON.stringify(protokoll)}\nprintf '%s\\n' "$TESTDAUER_DATEI" > ${JSON.stringify(`${protokoll}-dauer`)}\n`,
    );
    const schritt = testSchritt();
    const umgebung = runnerUmgebung({
      ...umgebungFuer(schritt, BROWSER, kontext),
      PATH: `${bin}:${process.env.PATH}`,
      RUNNER_TEMP: ordner,
      GITHUB_OUTPUT: join(ordner, "ausgabe"),
      GITHUB_ENV: join(ordner, "env"),
    });
    const { status, ausgabe } = await bash(schritt.name, schritt.run, { cwd: ordner, umgebung });
    const argumente = existsSync(protokoll)
      ? readFileSync(protokoll, "utf8").split("\n").filter(Boolean)
      : undefined;
    const dauerDatei = existsSync(`${protokoll}-dauer`)
      ? readFileSync(`${protokoll}-dauer`, "utf8").trim()
      : undefined;
    return { status, ausgabe, argumente, dauerDatei, kontext };
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

test("Die Verteilung der Widget-Browsertests rechnet mit so vielen gleichzeitigen Dateien, wie ihre Teile wirklich laufen lassen", ZEITGRENZE, async () => {
  const dateien = widgetDateien(25);
  const dauern = gestreuteDauern(dateien);
  const { ausgaben } = await auswahlLaufen(
    "merge_group",
    { betroffen: true, dateien },
    { ghSkript: ghMitDauern(dauern) },
  );
  const { verteilung } = teileAus(ausgaben);
  const { argumente } = await teilStarten(verteilung, 0);
  const gleichzeitig = gleichzeitigeDateien(argumente);
  assert.deepEqual(
    verteilung,
    await verteilungFuer(dateien, { dauern, teile: verteilung.length, gleichzeitig }),
    `Jeder Teil startet ${gleichzeitig} Dateien gleichzeitig. Rechnet die Verteilung mit einer anderen Zahl, sind die Teile verschieden lange beschäftigt`,
  );
});

test("Die Widget-Browsertests laufen als Matrix über die Teile der Widget-Auswahl, ein roter Teil bricht die anderen nicht ab", () => {
  const browser = job(BROWSER);
  assert.equal(
    browser.name,
    "Widget-Browsertests ${{ matrix.teil }}/${{ needs.widget-auswahl.outputs.anzahl }}",
    "Jeder Teil heißt Widget-Browsertests <teil>/<anzahl>",
  );
  assert.match(
    String(browser.strategy?.matrix?.teil ?? ""),
    /^\$\{\{\s*fromJSON\(needs\.widget-auswahl\.outputs\.teile\)\s*\}\}$/,
    "Die Teile kommen aus widget-auswahl",
  );
  assert.equal(browser.strategy?.["fail-fast"], false, "fail-fast: false");
  assert.equal(
    laeuft(browser.if, {
      github: EREIGNISSE.push,
      inputs: HERMES,
      needs: browserKontext([["a.test.js"]], 0).needs,
    }),
    false,
    "Bei push laufen keine Widget-Browsertests",
  );
  assert.equal(
    laeuft(browser.if, {
      github: EREIGNISSE.pull_request,
      inputs: AUFRUF_EINGABEN,
      needs: browserKontext([["a.test.js"]], 0).needs,
    }),
    false,
    "Im Aufruf laufen keine Widget-Browsertests",
  );
});

test("Jeder Teil startet genau seine Dateien mit --ohne-ueberspringen --chrome-pruefen und schreibt seine Dauern nach dauer-<teil>.json", ZEITGRENZE, async () => {
  const verteilung = [
    ["test/gemeinsam/a.test.js", "test/gemeinsam/b.test.js"],
    ["test/gemeinsam/c.test.js"],
    ["test/gemeinsam/d.test.js"],
  ];
  for (const [index, dateien] of verteilung.entries()) {
    const { status, ausgabe, argumente, dauerDatei, kontext } = await teilStarten(verteilung, index);
    assert.ok(
      laufendeSchritte(job(BROWSER), kontext).includes(testSchritt()),
      `Teil ${index + 1} startet die Tests, wenn die Änderung betroffen ist`,
    );
    assert.equal(status, 0, `Teil ${index + 1} läuft durch:\n${ausgabe}`);
    assert.deepEqual(
      argumente,
      [
        "test",
        "--",
        ...dateien,
        "--ohne-ueberspringen",
        "--chrome-pruefen",
        "--",
        "--test-concurrency=4",
      ],
      `Teil ${index + 1} startet genau seine Dateien`,
    );
    assert.equal(
      dauerDatei,
      `dauer-${index + 1}.json`,
      `Teil ${index + 1} schreibt seine Dauern nach dauer-${index + 1}.json`,
    );
  }
});

test("Ist die Liste eines Teils leer, obwohl die Änderung betroffen ist, ist der Teil rot und startet keine Tests", ZEITGRENZE, async () => {
  const verteilung = [["test/gemeinsam/a.test.js"], []];
  const { status, argumente } = await teilStarten(verteilung, 1);
  assert.notEqual(status, 0, "Ein leerer Teil eines betroffenen Laufs ist rot");
  assert.equal(argumente, undefined, "Ein leerer Teil startet npm test nicht");
});

test("Ist die Änderung nicht betroffen, läuft ein Teil, der nach dem Checkout alles überspringt und damit grün ist", () => {
  const kontext = browserKontext([[]], 0);
  assert.equal(
    laeuft(job(BROWSER).if, kontext),
    true,
    "Der Teil startet, damit CI ihn als success und nie als skipped sieht",
  );
  const laufend = laufendeSchritte(job(BROWSER), kontext, GRUEN)
    .filter((schritt) => !String(schritt.uses ?? "").startsWith(UPLOAD))
    .map((schritt) => schritt.name ?? schritt.uses);
  const checkout = (job(BROWSER).steps ?? [])
    .filter((schritt) => String(schritt.uses ?? "").startsWith("actions/checkout@"))
    .map((schritt) => schritt.name ?? schritt.uses);
  assert.deepEqual(
    laufend,
    checkout,
    `Nach dem Checkout läuft bei nicht betroffener Änderung kein Schritt außer dem Hochladen von Artefakten, gelaufen: ${laufend.join(", ")}`,
  );
});

test("Jeder Teil lädt seine Dauern als widget-dauer-<teil> hoch, auch bei Rot und ohne davon rot zu werden, und sein Protokoll unter eigenem Namen", () => {
  const schritte = job(BROWSER).steps ?? [];
  const testlauf = schritte.indexOf(testSchritt());
  const dauern = schritte.find(
    (schritt) =>
      String(schritt.uses ?? "").startsWith(UPLOAD) &&
      schritt.with?.name === "widget-dauer-${{ matrix.teil }}",
  );
  assert.ok(dauern, "Ein Schritt lädt das Artefakt widget-dauer-<teil> hoch");
  assert.ok(schritte.indexOf(dauern) > testlauf, "Das Hochladen folgt auf den Testlauf");
  assert.equal(
    String(dauern.if ?? "").replace(/^\$\{\{\s*|\s*\}\}$/g, ""),
    "always()",
    "Die Dauern werden auch bei rotem Testlauf hochgeladen",
  );
  assert.equal(
    dauern["continue-on-error"],
    true,
    "Scheitert das Hochladen der Dauern, wird der Teil davon nicht rot",
  );
  assert.ok(
    String(dauern.with.path).includes("dauer-${{ matrix.teil }}.json"),
    "Das Artefakt enthält dauer-<teil>.json",
  );
  const protokoll = schritte.find(
    (schritt) =>
      String(schritt.uses ?? "").startsWith(UPLOAD) &&
      String(schritt.with?.name ?? "").startsWith("protokoll-widget-browser"),
  );
  assert.equal(
    protokoll?.with?.name,
    "protokoll-widget-browser-${{ matrix.teil }}",
    "Jeder rote Teil lädt sein Protokoll unter eigenem Namen hoch, sonst stoßen zwei rote Teile zusammen",
  );
});

test("Der Name testlauf-* bleibt den tests-Teilen vorbehalten, damit verteilung und mutation keine Widget-Dauern mitnehmen", () => {
  for (const name of [AUSWAHL, BROWSER]) {
    for (const schritt of job(name).steps ?? []) {
      assert.doesNotMatch(
        String(schritt.with?.name ?? ""),
        /^testlauf-/,
        `${name} lädt kein Artefakt testlauf-* hoch`,
      );
    }
  }
});

function sammelSchritt() {
  const schritt = (job("ci").steps ?? []).find(
    (eintrag) => eintrag.name === "Alle Pflicht-Jobs erfolgreich",
  );
  assert.ok(schritt, "Schritt „Alle Pflicht-Jobs erfolgreich“ fehlt");
  return schritt;
}

async function pflichtCheck(ereignis, ergebnisse) {
  const needs = [job("ci").needs].flat();
  const alle = Object.fromEntries(
    needs.map((name) => [name, { result: ergebnisse[name] ?? "success", outputs: {} }]),
  );
  const kontext = { github: EREIGNISSE[ereignis], inputs: HERMES, needs: alle };
  const umgebung = runnerUmgebung(umgebungFuer(sammelSchritt(), "ci", kontext));
  const { name, run } = sammelSchritt();
  const { status } = await bash(name, run, { cwd: WURZEL, umgebung });
  return status;
}

test("Der Pflicht-Check CI ist rot, wenn die Widget-Auswahl oder ein Teil der Widget-Browsertests rot, abgebrochen oder übersprungen ist", ZEITGRENZE, async () => {
  const needs = [job("ci").needs].flat();
  assert.ok(needs.includes(AUSWAHL), "CI wartet auf die Widget-Auswahl");
  assert.ok(needs.includes(BROWSER), "CI wartet auf die Widget-Browsertests");
  for (const ereignis of ["pull_request", "merge_group"]) {
    assert.equal(
      await pflichtCheck(ereignis, { lastlauf: "skipped", "nachgestellter-anruf": "skipped" }),
      0,
      `Bei ${ereignis} ist CI grün, wenn alle Widget-Jobs grün sind`,
    );
    for (const ergebnis of ["failure", "cancelled", "skipped"]) {
      assert.notEqual(
        await pflichtCheck(ereignis, { [AUSWAHL]: ergebnis }),
        0,
        `Bei ${ereignis} ist CI rot, wenn die Widget-Auswahl ${ergebnis} ist`,
      );
      assert.notEqual(
        await pflichtCheck(ereignis, { [BROWSER]: ergebnis }),
        0,
        `Bei ${ereignis} ist CI rot, wenn die Widget-Browsertests ${ergebnis} sind`,
      );
    }
    assert.notEqual(
      await pflichtCheck(ereignis, { [AUSWAHL]: "failure", [BROWSER]: "skipped" }),
      0,
      `Bei ${ereignis} ist CI rot, wenn die Widget-Auswahl rot ist und die Widget-Browsertests deshalb übersprungen werden`,
    );
    assert.notEqual(
      await pflichtCheck(ereignis, { [AUSWAHL]: "failure", [BROWSER]: "skipped", wiederholung: "skipped" }),
      0,
      `Bei ${ereignis} ist CI rot, wenn die Widget-Auswahl rot ist und deshalb Widget-Browsertests und Wiederholung übersprungen werden`,
    );
  }
});
