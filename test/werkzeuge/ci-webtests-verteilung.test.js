import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, test } from "node:test";

import { gestreuteDauern, gleichzeitigeDateien, verteilungFuer } from "../helpers/testverteilung.js";
import { arbeitsplatz, jobAusfuehren, schreibeDateien } from "../helpers/workflow-aufruf.js";
import {
  AUFRUF_EINGABEN,
  EREIGNISSE,
  auswerten,
  laeuft,
  runnerUmgebung,
  textMitAusdruecken,
  workflow,
} from "../helpers/workflow-ausdruck.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const WORKFLOW = workflow("ci.yml");
const WEBTESTS = WORKFLOW.jobs.webtests;
const WEB_TEILE = 8;
const LANG_MS = 100_000;
const KURZ_MS = 10;
const NEUESTER_LAUF = 4713;
const LANGE_DATEI_MS = 240_000;
const ALLE_UEBRIGEN_ZUSAMMEN_MS = 1_040_000;
const UPLOAD = "actions/upload-artifact@";
const WARNUNG = /::warning::/;
const ZEITGRENZE = { timeout: 240_000 };
const HERMES = {};
const WEBSITE_BETROFFEN = { betroffen: "true", dateien: JSON.stringify("/apps/web/") };
const DREI_TEILE = [
  ["apps/web/test/a.test.js"],
  ["apps/web/test/b.test.js", "apps/web/test/tief/c.test.js"],
  ["apps/web/test/d.test.js"],
];

const plaetze = [];
after(() => {
  for (const platz of plaetze) platz.aufraeumen();
});

function neuerPlatz(name) {
  const platz = arbeitsplatz(name);
  plaetze.push(platz);
  return platz;
}

function befehlErsetzen(platz, name, skript) {
  const pfad = join(platz.bin, name);
  writeFileSync(pfad, `#!/usr/bin/env bash\n${skript}`);
  chmodSync(pfad, 0o755);
}

function dateienImRepo(muster) {
  return execFileSync("git", ["ls-files", "--", `:(glob)${muster}`], {
    cwd: WURZEL,
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean);
}

function dauernJe(dateien, abweichend = {}) {
  return { ...Object.fromEntries(dateien.map((datei) => [datei, KURZ_MS])), ...abweichend };
}

const WEB_DATEIEN = dateienImRepo("apps/web/test/**/*.test.js");
const HERMES_DATEIEN = dateienImRepo("test/werkzeuge/*.test.js");

function gitIn(ordner, ...argumente) {
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...argumente], {
    cwd: ordner,
    env: runnerUmgebung(),
  });
}

function repoMitGeaendertemHermesCode() {
  const { arbeit } = neuerPlatz("web-verteilung-repo");
  const testdateienImRepo = [...dateienImRepo("test/**/*.test.js"), ...WEB_DATEIEN];
  cpSync(join(WURZEL, "tools"), join(arbeit, "tools"), { recursive: true });
  copyFileSync(join(WURZEL, ".dependency-cruiser.cjs"), join(arbeit, ".dependency-cruiser.cjs"));
  symlinkSync(join(WURZEL, "node_modules"), join(arbeit, "node_modules"));
  schreibeDateien(arbeit, {
    ".gitignore": "node_modules\n",
    "package.json": '{ "type": "module" }\n',
    "src/x.ts": "export const minuten = 1;\n",
    "test/gemeinsam/widget-im-rahmen.js": "export {};\n",
    "test/widget.test.js": 'import "./gemeinsam/widget-im-rahmen.js";\n',
    ...Object.fromEntries(testdateienImRepo.map((datei) => [datei, "export {};\n"])),
  });
  gitIn(arbeit, "init", "-q");
  gitIn(arbeit, "add", "-A");
  gitIn(arbeit, "commit", "-q", "-m", "Bestand");
  schreibeDateien(arbeit, { "src/x.ts": "export const minuten = 2;\n" });
  gitIn(arbeit, "commit", "-q", "-a", "-m", "Hermes-Code geändert");
  return arbeit;
}

const REPO = repoMitGeaendertemHermesCode();
const DAUERN_DER_TESTS = {
  "testlauf-1/dauer-1.json": dauernJe(dateienImRepo("test/werkzeuge/*.test.js")),
};

function ghKenntLaeufe(platz, laeufe, { kennzeichenLesbar = true } = {}) {
  const lager = join(platz.ordner, "artefakte");
  const ids = laeufe.map((_, index) => NEUESTER_LAUF - index);
  const dateien = laeufe.flatMap(({ artefakte, defekt = "keines" }, index) => [
    ...Object.entries(artefakte).map(([pfad, dauern]) => [
      `${ids[index]}/${pfad}`,
      JSON.stringify(dauern),
    ]),
    [`${ids[index]}.defekt`, defekt],
  ]);
  schreibeDateien(lager, {
    ...Object.fromEntries(dateien),
    "laeufe.json": JSON.stringify({ workflow_runs: ids.map((id) => ({ id })) }),
    "kennzeichen.json": JSON.stringify({ artifacts: ids.filter((_, index) => laeufe[index].mitAuswahl).map((id) => ({ name: "tests-auswahl", workflow_run: { id } })) }),
  });
  befehlErsetzen(
    platz,
    "gh",
    `lager=${JSON.stringify(lager)}
if [ "$1" = "api" ]; then
  case "$*" in
    *event=merge_group*status=success*) liste=workflow_runs; antwort="$lager/laeufe.json" ;;
    */actions/artifacts\\?*name=tests-auswahl*) liste=artifacts; antwort="$lager/kennzeichen.json"; ${kennzeichenLesbar ? ":" : "echo 'HTTP 502' >&2; exit 1"} ;;
    *) exit 1 ;;
  esac
  anzahl=30; filter=.
  if [[ "$*" =~ per_page=([0-9]+) ]]; then anzahl=\${BASH_REMATCH[1]}; fi
  while [ $# -gt 0 ]; do
    case "$1" in -q|--jq) filter="$2"; shift ;; esac
    shift
  done
  jq --argjson anzahl "$anzahl" --arg liste "$liste" '.[$liste] |= .[:$anzahl]' "$antwort" | jq -r "$filter"
  exit
fi
[ "$1 $2" = "run download" ] || exit 1
shift 2
muster=(); ziel=.; lauf=
while [ $# -gt 0 ]; do
  case "$1" in
    -p|--pattern) muster+=("$2"); shift ;;
    -D|--dir) ziel="$2"; shift ;;
    -R|--repo) shift ;;
    *) lauf="$1" ;;
  esac
  shift
done
gefunden=1
for ordner in "$lager/$lauf"/*/; do
  name=$(basename "$ordner")
  for eines in "\${muster[@]}"; do
    case "$name" in $eines) ;; *) continue ;; esac
    if [ "$name" = "$(cat "$lager/$lauf.defekt")" ]; then
      echo "error downloading $name: unexpected EOF" >&2
      exit 1
    fi
    mkdir -p "$ziel/$name"
    for datei in "$ordner"*; do
      if [ -e "$ziel/$name/$(basename "$datei")" ]; then
        echo "error extracting zip archive: $ziel/$name/$(basename "$datei"): file exists" >&2
        exit 1
      fi
      cp "$datei" "$ziel/$name/"
    done
    gefunden=0
  done
done
[ "$gefunden" = 0 ] || echo "no artifact matches any of the names or patterns provided" >&2
exit $gefunden
`,
  );
}

async function verteilungNachLaeufen(github, laeufe, optionen) {
  const platz = neuerPlatz("web-verteilung");
  if (laeufe === undefined) befehlErsetzen(platz, "gh", "echo 'HTTP 404' >&2\nexit 1\n");
  else ghKenntLaeufe(platz, laeufe, optionen);
  const lauf = await jobAusfuehren(WORKFLOW, "verteilung", {
    kontext: { github, inputs: HERMES },
    platz: { ...platz, arbeit: REPO },
  });
  const protokoll = lauf.gelaufen
    .map(({ schritt, ausgabe }) => `${schritt.name}: ${ausgabe}`)
    .join("\n");
  assert.equal(lauf.rot, false, `Der Job verteilung ist grün:\n${protokoll}`);
  return { ausgaben: lauf.ausgaben, protokoll };
}

function verteilungLaufen(github, artefakte) {
  return verteilungNachLaeufen(github, artefakte === undefined ? undefined : [{ artefakte }]);
}

function webKontext(github, ausgaben) {
  const needs = {
    verteilung: { result: "success", outputs: ausgaben },
    "website-auswahl": { result: "success", outputs: WEBSITE_BETROFFEN },
  };
  return { github, inputs: HERMES, needs };
}

function mitAufgeloestenBefehlen(job, kontext) {
  const steps = job.steps.map((schritt) =>
    schritt.run === undefined
      ? schritt
      : { ...schritt, run: textMitAusdruecken(schritt.run, kontext) },
  );
  return { ...WORKFLOW, jobs: { teil: { ...job, steps } } };
}

function hochgeladen(schritt, kontext) {
  const { name, path } = schritt.with;
  const pfade = textMitAusdruecken(path, kontext).split("\n");
  return {
    name: textMitAusdruecken(name, kontext),
    pfade: pfade.filter(Boolean),
    darfScheitern: schritt["continue-on-error"] === true,
  };
}

async function teilStarten(job, basis, { teil, index, anzahl, npmStatus = 0 }) {
  const platz = neuerPlatz("web-teil");
  const aufruf = join(platz.ordner, "npm-aufruf");
  befehlErsetzen(
    platz,
    "npm",
    `printf '%s\\n' "$@" > ${JSON.stringify(aufruf)}
if [ -n "\${TESTDAUER_DATEI:-}" ]; then echo '{}' > "$TESTDAUER_DATEI"; fi
exit ${npmStatus}
`,
  );
  const kontext = {
    ...basis,
    matrix: { teil },
    strategy: { "job-index": index, "job-total": anzahl },
  };
  const lauf = await jobAusfuehren(mitAufgeloestenBefehlen(job, kontext), "teil", {
    kontext,
    platz,
  });
  const argumente = existsSync(aufruf)
    ? readFileSync(aufruf, "utf8").split("\n").filter(Boolean)
    : undefined;
  const schritte = lauf.gelaufen.map(({ schritt }) => schritt);
  const uploads = schritte
    .filter(({ uses }) => String(uses ?? "").startsWith(UPLOAD))
    .map((schritt) => hochgeladen(schritt, kontext));
  return { rot: lauf.rot, argumente, uploads, arbeit: platz.arbeit };
}

async function npmAufrufeDerWebTeile(github, ausgaben) {
  const basis = webKontext(github, ausgaben);
  assert.ok(laeuft(WEBTESTS.if, basis), `Die Web-Tests laufen bei ${github.event_name}`);
  const { teil: matrix } = WEBTESTS.strategy.matrix;
  const teile = typeof matrix === "string" ? auswerten(matrix, basis) : matrix;
  const laeufe = await Promise.all(
    teile.map((teil, index) => teilStarten(WEBTESTS, basis, { teil, index, anzahl: teile.length })),
  );
  return laeufe.map(({ argumente }) => argumente ?? []);
}

function testdateien(argumente) {
  return argumente.filter((argument) => argument.endsWith(".test.js"));
}

async function alleWebTeileStarten(github, ausgaben) {
  return (await npmAufrufeDerWebTeile(github, ausgaben)).map(testdateien);
}

function fertigNach(argumente, dauern) {
  const plaetze = Array.from({ length: gleichzeitigeDateien(argumente) }, () => 0);
  for (const datei of testdateien(argumente).sort()) {
    const naechster = plaetze.indexOf(Math.min(...plaetze));
    plaetze[naechster] += dauern[datei];
  }
  return Math.max(...plaetze);
}

function pruefeJedeWebDateiGenauEinmal(teile) {
  assert.equal(teile.length, WEB_TEILE, `Die Web-Tests laufen auf ${WEB_TEILE} Teilen`);
  const gestartet = teile.flat();
  assert.deepEqual(
    WEB_DATEIEN.filter((datei) => !gestartet.includes(datei)),
    [],
    `Jede Web-Testdatei wird einem Teil genannt. Gestartet wurde: ${gestartet.join(" ")}`,
  );
  assert.deepEqual(
    [...gestartet].sort(),
    [...WEB_DATEIEN].sort(),
    "Keine Datei läuft doppelt, und kein Teil startet etwas anderes als Web-Testdateien",
  );
}

function ohneDatei(dauern, datei) {
  return Object.fromEntries(Object.entries(dauern).filter(([name]) => name !== datei));
}

function alleinLaufende(teile) {
  return teile.filter((teil) => teil.length === 1).flat();
}

test("Hat der letzte grüne Lauf der Merge-Schlange keine Website-Tests ausgeführt, verteilt die CI sie nach den Dauern des Laufs davor", ZEITGRENZE, async () => {
  const lang = WEB_DATEIEN.at(-1);
  const { ausgaben, protokoll } = await verteilungNachLaeufen(EREIGNISSE.pull_request, [
    { artefakte: DAUERN_DER_TESTS },
    {
      artefakte: {
        ...DAUERN_DER_TESTS,
        "web-dauer-1/dauer-1.json": dauernJe(WEB_DATEIEN, { [lang]: LANG_MS }),
      },
    },
  ]);
  const teile = await alleWebTeileStarten(EREIGNISSE.pull_request, ausgaben);
  pruefeJedeWebDateiGenauEinmal(teile);
  assert.deepEqual(
    alleinLaufende(teile),
    [lang],
    `${lang} dauerte im vorletzten Lauf ${LANG_MS} ms, jede andere Datei ${KURZ_MS} ms. Sie läuft allein, sonst reißt ihr Teil seine Zeitgrenze`,
  );
  assert.doesNotMatch(protokoll, WARNUNG, "Sind Dauern da, warnt die Verteilung nicht");
});

const [LANG_IM_NEUEREN, LANG_IM_AELTEREN] = WEB_DATEIEN;
const NEUERE_WEB_DAUERN = ohneDatei(
  dauernJe(WEB_DATEIEN, { [LANG_IM_NEUEREN]: LANG_MS }),
  LANG_IM_AELTEREN,
);
const AELTERE_WEB_DAUERN = ohneDatei(
  dauernJe(WEB_DATEIEN, { [LANG_IM_AELTEREN]: LANG_MS }),
  LANG_IM_NEUEREN,
);

for (const { name, laeufe, allein } of [
  {
    name: "Haben mehrere ältere Läufe der Merge-Schlange Dauern der Website-Tests, gelten nur die des neuesten davon",
    laeufe: [
      { artefakte: DAUERN_DER_TESTS },
      { artefakte: { "web-dauer-1/dauer-1.json": NEUERE_WEB_DAUERN } },
      { artefakte: { "web-dauer-1/dauer-1.json": AELTERE_WEB_DAUERN } },
    ],
    allein: LANG_IM_NEUEREN,
  },
  {
    name: "Bricht der Download der Website-Dauern nach einem Teil ab, gelten nur die Dauern des nächstälteren Laufs",
    laeufe: [
      {
        artefakte: {
          ...DAUERN_DER_TESTS,
          "web-dauer-1/dauer-1.json": NEUERE_WEB_DAUERN,
          "web-dauer-2/dauer-2.json": {},
        },
        defekt: "web-dauer-2",
      },
      {
        artefakte: {
          "web-dauer-1/dauer-1.json": ohneDatei(AELTERE_WEB_DAUERN, LANG_IM_AELTEREN),
          "web-dauer-2/dauer-2.json": { [LANG_IM_AELTEREN]: LANG_MS },
        },
      },
    ],
    allein: LANG_IM_AELTEREN,
  },
]) {
  test(name, ZEITGRENZE, async () => {
    const { ausgaben } = await verteilungNachLaeufen(EREIGNISSE.merge_group, laeufe);
    const teile = await alleWebTeileStarten(EREIGNISSE.merge_group, ausgaben);
    pruefeJedeWebDateiGenauEinmal(teile);
    assert.deepEqual(
      alleinLaufende(teile),
      [allein],
      `Nur ${allein} läuft allein. In jedem der Läufe ist eine andere Datei die lange, daran ist zu sehen, wessen Dauern gelten`,
    );
  });
}

test("Kommen die Dauern der Website-Tests aus einem älteren Lauf, verteilt die CI alle anderen Tests weiter nach dem letzten grünen Lauf", ZEITGRENZE, async () => {
  const dateien = dateienImRepo("test/werkzeuge/*.test.js");
  const [langImLetzten, langImAelteren] = dateien;
  const jedeAndere = dauernJe(dateienImRepo("test/**/*.test.js"));
  const { ausgaben } = await verteilungNachLaeufen(EREIGNISSE.merge_group, [
    {
      artefakte: {
        "testlauf-1/dauer-1.json": ohneDatei(
          { ...jedeAndere, [langImLetzten]: LANG_MS },
          langImAelteren,
        ),
      },
    },
    {
      artefakte: {
        "testlauf-2/dauer-2.json": { ...jedeAndere, [langImAelteren]: LANG_MS },
        "web-dauer-1/dauer-1.json": dauernJe(WEB_DATEIEN),
      },
    },
  ]);
  assert.deepEqual(
    alleinLaufende(JSON.parse(ausgaben.verteilung)),
    [langImLetzten],
    `Nur ${langImLetzten} läuft allein, denn im letzten Lauf dauerte sie ${LANG_MS} ms. ${langImAelteren} war nur im älteren Lauf lang`,
  );
});

test("Lief im letzten grünen Lauf der Merge-Schlange nur eine Auswahl der Hermes-Tests, verteilt die CI nach den Dauern des letzten Laufs mit allen", ZEITGRENZE, async () => {
  const [langInDerAuswahl, langImVollenLauf] = HERMES_DATEIEN;
  const jedeAndere = dauernJe(dateienImRepo("test/**/*.test.js"));
  const { ausgaben } = await verteilungNachLaeufen(EREIGNISSE.merge_group, [
    { mitAuswahl: true, artefakte: { "testlauf-1/dauer-1.json": { [langInDerAuswahl]: LANG_MS, [langImVollenLauf]: KURZ_MS } } },
    { mitAuswahl: true, artefakte: {} },
    { artefakte: { "testlauf-1/dauer-1.json": { ...jedeAndere, [langImVollenLauf]: LANG_MS } } },
  ]);
  assert.deepEqual(
    alleinLaufende(JSON.parse(ausgaben.verteilung)),
    [langImVollenLauf],
    `Nur ${langImVollenLauf} läuft allein, denn im letzten Lauf mit allen Tests dauerte sie ${LANG_MS} ms`,
  );
});

test("Ist nicht lesbar, in welchen Läufen nur eine Auswahl lief, warnt die Verteilung, bleibt grün und startet jede Testdatei genau einmal", ZEITGRENZE, async () => {
  const { ausgaben, protokoll } = await verteilungNachLaeufen(
    EREIGNISSE.merge_group,
    [{ artefakte: { ...DAUERN_DER_TESTS, "web-dauer-1/dauer-1.json": dauernJe(WEB_DATEIEN) } }],
    { kennzeichenLesbar: false },
  );
  const gestartet = JSON.parse(ausgaben.verteilung).flat();
  assert.match(protokoll, WARNUNG, "Ohne Dauern werden die Teile ungleich lang, das soll jemand sehen");
  assert.deepEqual(gestartet.filter((datei) => HERMES_DATEIEN.includes(datei)).sort(), [...HERMES_DATEIEN].sort());
});

test("Startet die längste Web-Testdatei als letzte im Alphabet, wartet kein Teil der Web-Tests länger als auf diese eine Datei", ZEITGRENZE, async () => {
  const lang = [...WEB_DATEIEN].sort().at(-1);
  const kurz = Math.round(ALLE_UEBRIGEN_ZUSAMMEN_MS / (WEB_DATEIEN.length - 1));
  const dauern = {
    ...Object.fromEntries(WEB_DATEIEN.map((datei) => [datei, kurz])),
    [lang]: LANGE_DATEI_MS,
  };
  const { ausgaben } = await verteilungLaufen(EREIGNISSE.pull_request, {
    ...DAUERN_DER_TESTS,
    "web-dauer-1/dauer-1.json": dauern,
  });
  const aufrufe = await npmAufrufeDerWebTeile(EREIGNISSE.pull_request, ausgaben);
  pruefeJedeWebDateiGenauEinmal(aufrufe.map(testdateien));
  const enden = aufrufe.map((argumente) => fertigNach(argumente, dauern));
  assert.ok(
    Math.max(...enden) <= LANGE_DATEI_MS,
    `Kein Teil läuft länger als die ${LANGE_DATEI_MS} ms der längsten Datei. Node startet die Dateien alphabetisch, die Teile sind fertig nach ${enden.join(", ")} ms`,
  );
  assert.deepEqual(
    aufrufe.map(testdateien).find((teil) => teil.includes(lang)),
    [lang],
    `${lang} läuft allein, denn jede Datei davor würde ihren Start verzögern`,
  );
});

for (const { name, artefakt, dateien, teile, verteilung } of [
  { name: "tests", artefakt: "testlauf-1", dateien: dateienImRepo("test/**"), teile: "teile", verteilung: "verteilung" },
  { name: "webtests", artefakt: "web-dauer-1", dateien: WEB_DATEIEN, teile: "web_teile", verteilung: "web_verteilung" },
]) {
  test(`Die Verteilung für den Job ${name} rechnet mit so vielen gleichzeitigen Dateien, wie seine Teile wirklich laufen lassen`, ZEITGRENZE, async () => {
    const dauern = gestreuteDauern(dateien);
    const github = EREIGNISSE.merge_group;
    const { ausgaben } = await verteilungLaufen(github, { [`${artefakt}/dauer-1.json`]: dauern });
    const erhalten = JSON.parse(ausgaben[verteilung]);
    const nummern = JSON.parse(ausgaben[teile]);
    const job = WORKFLOW.jobs[name];
    const nurTestlauf = {
      ...job,
      steps: job.steps.filter(({ run }) => /\bnpm test\b/.test(run ?? "")),
    };
    const { argumente } = await teilStarten(nurTestlauf, webKontext(github, ausgaben), {
      teil: nummern[0],
      index: 0,
      anzahl: nummern.length,
    });
    const gleichzeitig = gleichzeitigeDateien(argumente);
    assert.deepEqual(
      erhalten,
      await verteilungFuer(erhalten.flat(), { dauern, teile: erhalten.length, gleichzeitig }),
      `Jeder Teil startet ${gleichzeitig} Dateien gleichzeitig. Rechnet die Verteilung mit einer anderen Zahl, sind die Teile verschieden lange beschäftigt`,
    );
  });
}

test("Jede Web-Testdatei läuft in genau einem Teil der Web-Tests und in keinem Teil der Tests", ZEITGRENZE, async () => {
  assert.ok(WEB_DATEIEN.length > WEB_TEILE, "Es gibt Web-Testdateien");
  const { ausgaben } = await verteilungLaufen(EREIGNISSE.merge_group, {
    ...DAUERN_DER_TESTS,
    "web-dauer-1/dauer-1.json": dauernJe(WEB_DATEIEN),
  });
  const tests = JSON.parse(ausgaben.verteilung).flat();
  assert.ok(tests.length > 0, "Der Job tests bekommt weiter seine Dateien");
  assert.deepEqual(
    tests.filter((datei) => datei.startsWith("apps/web/")),
    [],
    "Der Job tests startet keine Web-Testdatei",
  );
  pruefeJedeWebDateiGenauEinmal(await alleWebTeileStarten(EREIGNISSE.merge_group, ausgaben));
});

for (const [fall, artefakte] of [
  ["Sind gar keine Dauern abrufbar", undefined],
  ["Gibt es nur Dauern der Tests, aber keine der Web-Tests", DAUERN_DER_TESTS],
]) {
  test(`${fall}, warnt die CI, bleibt grün und startet jede Web-Testdatei genau einmal auf 3 Teilen`, ZEITGRENZE, async () => {
    const { ausgaben, protokoll } = await verteilungLaufen(EREIGNISSE.merge_group, artefakte);
    assert.match(
      protokoll,
      WARNUNG,
      "Ohne Dauern der Web-Tests steht eine Warnung im Protokoll, sonst merkt niemand, dass die Teile ungleich lang werden",
    );
    pruefeJedeWebDateiGenauEinmal(await alleWebTeileStarten(EREIGNISSE.merge_group, ausgaben));
  });
}

function zweiterTeil(verteilung, npmStatus) {
  const basis = webKontext(EREIGNISSE.pull_request, {
    web_teile: JSON.stringify(verteilung.map((_, index) => index + 1)),
    web_verteilung: JSON.stringify(verteilung),
  });
  return teilStarten(WEBTESTS, basis, { teil: 2, index: 1, anzahl: verteilung.length, npmStatus });
}

test("Teil 2 der Web-Tests startet genau seine Dateien, ohne Überspringen, mit geprüftem Chrome und ohne eigene Aufteilung durch Node", ZEITGRENZE, async () => {
  const { rot, argumente } = await zweiterTeil(DREI_TEILE);
  assert.deepEqual(argumente, [
    "test",
    "--",
    ...DREI_TEILE[1],
    "--ohne-ueberspringen",
    "--chrome-pruefen",
    "--",
    "--test-concurrency=4",
  ]);
  assert.equal(rot, false, "Sind die Tests grün, ist der Teil grün");
});

test("Bekommt ein Teil der Web-Tests keine Dateien, ist er rot und startet keine Tests", ZEITGRENZE, async () => {
  const { rot, argumente } = await zweiterTeil([DREI_TEILE[0], [], DREI_TEILE[2]]);
  assert.equal(argumente, undefined, "Ohne Dateien startet npm test nicht, es liefe sonst alles");
  assert.equal(rot, true, "Ein Teil ohne Dateien ist rot, sonst fiele er niemandem auf");
});

for (const [farbe, npmStatus] of [
  ["grün", 0],
  ["rot", 1],
]) {
  test(`Ist Teil 2 der Web-Tests ${farbe}, lädt er seine Dauern als web-dauer-2 hoch`, ZEITGRENZE, async () => {
    const { rot, uploads, arbeit } = await zweiterTeil(DREI_TEILE, npmStatus);
    assert.equal(rot, npmStatus !== 0, `Der Teil ist ${farbe} wie seine Tests`);
    const dauern = uploads.find(({ name }) => name === "web-dauer-2");
    const namen = uploads.map(({ name }) => name).join(", ") || "nichts";
    assert.ok(dauern, `Das Artefakt web-dauer-2 wird hochgeladen, hochgeladen wurde: ${namen}`);
    assert.deepEqual(dauern.pfade, ["dauer-2.json"], "Das Artefakt enthält dauer-2.json");
    assert.ok(existsSync(join(arbeit, "dauer-2.json")), "Der Testlauf schreibt dauer-2.json");
    assert.equal(dauern.darfScheitern, true, "Ein Fehler beim Hochladen macht den Teil nicht rot");
    assert.doesNotMatch(
      namen,
      /testlauf-/,
      "testlauf-* gehört den Tests, der Job mutation überschriebe sonst deren Dauern",
    );
  });
}

test("Ruft ein anderes Repo die CI auf, werden nur seine eigenen Testdateien verteilt und keine Web-Tests", ZEITGRENZE, async () => {
  const platz = neuerPlatz("web-aufruf");
  const eigene = ["maschine/a.test.mjs", "maschine/b.test.mjs"];
  const dateien = [...eigene, "apps/web/test/fremd.test.js"];
  schreibeDateien(platz.arbeit, Object.fromEntries(dateien.map((datei) => [datei, ""])));
  const git = { cwd: platz.arbeit, env: runnerUmgebung() };
  execFileSync("git", ["init", "-q"], git);
  execFileSync("git", ["add", "-A"], git);
  const kontext = { github: EREIGNISSE.pull_request, inputs: AUFRUF_EINGABEN };
  const { rot, ausgaben } = await jobAusfuehren(WORKFLOW, "verteilung", { kontext, platz });
  assert.equal(rot, false, "Der Job verteilung ist im Aufruf grün");
  assert.deepEqual(JSON.parse(ausgaben.verteilung).flat().sort(), eigene, "Seine Tests laufen");
  assert.doesNotMatch(JSON.stringify(ausgaben), /fremd\.test\.js/, "Es gibt keine Web-Verteilung");
  assert.equal(laeuft(WEBTESTS.if, kontext), false, "Im Aufruf laufen keine Web-Tests");
});

test("Ruft ein anderes Repo die CI auf, gleicht die Verteilung weiter die Summe der Dauern aus, denn wie viele Dateien dort gleichzeitig laufen, ist nicht bekannt", ZEITGRENZE, async () => {
  const platz = neuerPlatz("web-aufruf-dauern");
  const [a, b, x, y, z] = ["a", "b", "x", "y", "z"].map((name) => `maschine/${name}.test.mjs`);
  const dauern = { [a]: 4, [b]: 4, [x]: 6, [y]: 6, [z]: 8 };
  ghKenntLaeufe(platz, [{ artefakte: { "testlauf-1/dauer-1.json": dauern } }]);
  schreibeDateien(platz.arbeit, Object.fromEntries(Object.keys(dauern).map((datei) => [datei, ""])));
  const git = { cwd: platz.arbeit, env: runnerUmgebung() };
  execFileSync("git", ["init", "-q"], git);
  execFileSync("git", ["add", "-A"], git);
  const inputs = { ...AUFRUF_EINGABEN, teile: 2 };
  const kontext = { github: EREIGNISSE.pull_request, inputs };
  const { rot, ausgaben } = await jobAusfuehren(WORKFLOW, "verteilung", { kontext, platz });
  assert.equal(rot, false, "Der Job verteilung ist im Aufruf grün");
  assert.deepEqual(
    JSON.parse(ausgaben.verteilung).map((teil) => teil.sort()),
    [[a, b, z], [x, y]],
    "Teil 1 dauert zusammen 16, Teil 2 zusammen 12, wie vor der Rechnung mit gleichzeitigen Dateien",
  );
});
