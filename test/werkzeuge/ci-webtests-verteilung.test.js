import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, test } from "node:test";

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
const WEB_TEILE = 3;
const LANG_MS = 100_000;
const KURZ_MS = 10;
const UPLOAD = "actions/upload-artifact@";
const WARNUNG = /::warning::/;
const ZEITGRENZE = { timeout: 240_000 };
const HERMES = {};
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
const DAUERN_DER_TESTS = {
  "testlauf-1/dauer-1.json": dauernJe(dateienImRepo("test/werkzeuge/*.test.js")),
};

function ghLegtNurVerlangteArtefakteAb(platz, artefakte) {
  const lager = join(platz.ordner, "artefakte");
  const dateien = Object.entries(artefakte).map(([pfad, dauern]) => [pfad, JSON.stringify(dauern)]);
  schreibeDateien(lager, Object.fromEntries(dateien));
  befehlErsetzen(
    platz,
    "gh",
    `if [ "$1" = "api" ]; then
  case "$*" in *event=merge_group*status=success*) echo 4711; exit 0 ;; esac
  exit 1
fi
[ "$1 $2" = "run download" ] || exit 1
muster=(); ziel=.
while [ $# -gt 0 ]; do
  case "$1" in
    -p|--pattern) muster+=("$2"); shift ;;
    -D|--dir) ziel="$2"; shift ;;
  esac
  shift
done
gefunden=1
for ordner in ${JSON.stringify(lager)}/*/; do
  name=$(basename "$ordner")
  for eines in "\${muster[@]}"; do
    case "$name" in $eines) mkdir -p "$ziel/$name"; cp "$ordner"* "$ziel/$name/"; gefunden=0 ;; esac
  done
done
exit $gefunden
`,
  );
}

async function verteilungLaufen(github, artefakte) {
  const platz = neuerPlatz("web-verteilung");
  if (artefakte === undefined) befehlErsetzen(platz, "gh", "echo 'HTTP 404' >&2\nexit 1\n");
  else ghLegtNurVerlangteArtefakteAb(platz, artefakte);
  const lauf = await jobAusfuehren(WORKFLOW, "verteilung", {
    kontext: { github, inputs: HERMES },
    platz: { ...platz, arbeit: WURZEL },
  });
  const protokoll = lauf.gelaufen
    .map(({ schritt, ausgabe }) => `${schritt.name}: ${ausgabe}`)
    .join("\n");
  assert.equal(lauf.rot, false, `Der Job verteilung ist grün:\n${protokoll}`);
  return { ausgaben: lauf.ausgaben, protokoll };
}

function webKontext(github, ausgaben) {
  const needs = [WEBTESTS.needs ?? []]
    .flat()
    .map((name) => [name, { result: "success", outputs: name === "verteilung" ? ausgaben : {} }]);
  return { github, inputs: HERMES, needs: Object.fromEntries(needs) };
}

function mitAufgeloestenBefehlen(kontext) {
  const steps = WEBTESTS.steps.map((schritt) =>
    schritt.run === undefined
      ? schritt
      : { ...schritt, run: textMitAusdruecken(schritt.run, kontext) },
  );
  return { ...WORKFLOW, jobs: { webtests: { ...WEBTESTS, steps } } };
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

async function webTeilStarten(basis, { teil, index, anzahl, npmStatus = 0 }) {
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
  const lauf = await jobAusfuehren(mitAufgeloestenBefehlen(kontext), "webtests", {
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

async function alleWebTeileStarten(github, ausgaben) {
  const basis = webKontext(github, ausgaben);
  assert.ok(laeuft(WEBTESTS.if, basis), `Die Web-Tests laufen bei ${github.event_name}`);
  const { teil: matrix } = WEBTESTS.strategy.matrix;
  const teile = typeof matrix === "string" ? auswerten(matrix, basis) : matrix;
  const laeufe = await Promise.all(
    teile.map((teil, index) => webTeilStarten(basis, { teil, index, anzahl: teile.length })),
  );
  return laeufe.map(({ argumente }) =>
    (argumente ?? []).filter((argument) => argument.endsWith(".test.js")),
  );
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

test("Dauert eine Web-Testdatei laut letztem grünen Lauf der Merge-Schlange viel länger als alle anderen, läuft sie allein in einem der 3 Teile", ZEITGRENZE, async () => {
  const lang = WEB_DATEIEN.at(-1);
  const { ausgaben, protokoll } = await verteilungLaufen(EREIGNISSE.pull_request, {
    ...DAUERN_DER_TESTS,
    "web-dauer-1/dauer-1.json": dauernJe(WEB_DATEIEN, { [lang]: LANG_MS }),
  });
  const teile = await alleWebTeileStarten(EREIGNISSE.pull_request, ausgaben);
  assert.equal(teile.length, WEB_TEILE, `Die Web-Tests laufen auf ${WEB_TEILE} Teilen`);
  assert.deepEqual(
    teile.find((teil) => teil.includes(lang)),
    [lang],
    `${lang} läuft allein in einem Teil, die gemessenen Dauern aus web-dauer-* bestimmen also die Aufteilung`,
  );
  assert.doesNotMatch(protokoll, WARNUNG, "Sind alle Dauern da, warnt die Verteilung nicht");
});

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
  return webTeilStarten(basis, { teil: 2, index: 1, anzahl: verteilung.length, npmStatus });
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
