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
  ROT,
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

for (const [wann, github, inputs, laeuftSie] of [
  ["bei einem PR", EREIGNISSE.pull_request, HERMES, true],
  ["in der Merge-Schlange", EREIGNISSE.merge_group, HERMES, true],
  ["im Tageslauf", EREIGNISSE.schedule, HERMES, true],
  ["nach einem push auf master", EREIGNISSE.push, HERMES, false],
  ["bei einem PR im Aufruf aus einem anderen Repo", EREIGNISSE.pull_request, AUFRUF_EINGABEN, false],
  ["in der Merge-Schlange im Aufruf aus einem anderen Repo", EREIGNISSE.merge_group, AUFRUF_EINGABEN, false],
]) {
  test(`Die Widget-Auswahl läuft ${wann}${laeuftSie ? "" : " nicht"}`, () => {
    assert.equal(laeuft(job(AUSWAHL).if, { github, inputs }), laeuftSie);
  });
}

test("Die Widget-Browsertests warten auf die Widget-Auswahl, von der sie ihre Dateien bekommen", () => {
  assert.deepEqual([job(BROWSER).needs].flat(), [AUSWAHL]);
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
if [ "$1" = "api" ]; then
  case "$2" in *event=merge_group*) ;; *) exit 0 ;; esac
  case "$2" in *status=success*) echo 4711 ;; esac
  exit 0
fi
if [ "$1" = "run" ] && [ "$2" = "download" ]; then
  ziel=""
  muster=""
  while [ $# -gt 0 ]; do
    if [ "$1" = "-D" ] || [ "$1" = "--dir" ]; then ziel="$2"; fi
    if [ "$1" = "-p" ] || [ "$1" = "--pattern" ]; then muster="$2"; fi
    shift
  done
  [ "$muster" = "widget-dauer-*" ] || exit 1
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
  const dreiTeile = browserKontext([["a.test.js"], ["b.test.js"], ["c.test.js"]], 0);
  assert.equal(textMitAusdruecken(browser.strategy.matrix.teil, dreiTeile), "1,2,3", "bei drei Teilen der Auswahl");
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

test("Auch ein roter Teil lädt seine Dauern und sein Protokoll unter eigenem Namen hoch, und ein gescheitertes Hochladen der Dauern macht keinen Teil rot", () => {
  const kontext = browserKontext([["a.test.js"], ["b.test.js"]], 1);
  const uploads = laufendeSchritte(job(BROWSER), kontext, ROT)
    .filter((schritt) => String(schritt.uses).startsWith(UPLOAD))
    .map((schritt) => ({ name: textMitAusdruecken(schritt.with.name, kontext), pfad: textMitAusdruecken(schritt.with.path, kontext).trim(), darfScheitern: schritt["continue-on-error"] === true }));
  assert.deepEqual(
    uploads.toSorted((links, rechts) => links.name.localeCompare(rechts.name)),
    [
      { name: "protokoll-widget-browser-2", pfad: ".pruefung/regression.log", darfScheitern: false },
      { name: "widget-dauer-2", pfad: "dauer-2.json", darfScheitern: true },
    ],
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

test("Der Pflicht-Check CI wartet auf die Widget-Auswahl und die Widget-Browsertests", () => {
  const needs = [job("ci").needs].flat();
  assert.deepEqual([AUSWAHL, BROWSER].filter((name) => !needs.includes(name)), [], "ohne sie wird CI grün, bevor sie fertig sind");
});
