import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { arbeitsplatz, istHermesCheckout, jobAusfuehren, schreibeDateien } from "../helpers/workflow-aufruf.js";
import { EREIGNISSE, GRUEN, ROT, laufendeSchritte, runnerUmgebung, textMitAusdruecken, umgebungVon, workflow } from "../helpers/workflow-ausdruck.js";

const WERKZEUG = fileURLToPath(new URL("../../tools/src-herkunft.mjs", import.meta.url));
const WORKFLOW = workflow("src-herkunft.yml");
const REPO = "sundartha/bausystem";
const PR = 7;
const BOT = "sundartha-agent[bot]";
const KURZE_SHA_LAENGE = 7;
const ORDNER_DES_AUFRUFERS = "maschine/ helfer/ bin/ erweiterung/";
const UNGUELTIGE_ORDNER = [
  "**/",
  "*/",
  "maschine/**/",
  "a?/",
  "[ab]/",
  "./maschine/",
  "maschine/./",
  "../maschine/",
  "maschine/../",
  "/maschine/",
  "/",
  "maschine",
  "maschine//",
  "maschine/ helfer/**/",
  "",
  " ",
  "\t",
  "\n",
  "maschine/*.mjs",
  "maschine/{a,b}/",
  "~/",
  "$HOME/",
  "maschine\\",
  "maschine\\/",
  "C:/",
  "\"maschine/\"",
  "'maschine/'",
  "maschine/\u0007/",
  "maschine/ ./",
  "maschine/ helfer",
];
const HERMES = {};
const AUFRUF = { hermes_ref: "master", ordner: ORDNER_DES_AUFRUFERS };
const HERMES_SCHRITTE = ["Checkout", "Node 22", "Code unter src/ und Tests nur vom Bausystem"];
const EINGABE_IN_RUN = /\$\{\{[^}]*\binputs\./;
const WERKZEUG_DES_AUFRUFERS = /\bnode\s+"?(?:\.\/)?tools\//;
const OHNE_NETZ = `
const antworten = [
  ["/pulls/", { number: ${PR}, user: { login: ${JSON.stringify(BOT)} }, head: { ref: "paket/${PR}-h1", sha: "kopf", repo: { full_name: ${JSON.stringify(REPO)} } } }],
  ["/activity", []],
];
globalThis.fetch = async (adresse) => {
  const treffer = antworten.find(([teil]) => String(adresse).includes(teil));
  if (treffer === undefined) throw new Error("kein Netz im Test: " + adresse);
  return { ok: true, status: 200, json: async () => treffer[1], text: async () => JSON.stringify(treffer[1]), headers: new Headers() };
};
`;

const ordner = mkdtempSync(join(tmpdir(), "src-herkunft-aufruf-"));
const NETZ_ATTRAPPE = join(ordner, "ohne-netz.mjs");
writeFileSync(NETZ_ATTRAPPE, OHNE_NETZ);
const plaetze = [];
after(() => {
  rmSync(ordner, { recursive: true, force: true });
  for (const platz of plaetze) platz.aufraeumen();
});

function kurz(sha) {
  return sha.slice(0, KURZE_SHA_LAENGE);
}

function prStandBauen(wurzel, { fremd = {}, octopus = false, mergeDateien }) {
  const git = (...argumente) => execFileSync("git", ["-c", "user.name=jonas", "-c", "user.email=jonas@example.org", ...argumente], { cwd: wurzel, env: runnerUmgebung(), encoding: "utf8" }).trim();
  const commit = (dateien, titel) => {
    schreibeDateien(wurzel, dateien);
    git("add", "-A", "--", ".");
    git("commit", "-q", "--allow-empty", "-m", titel);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "master");
  const basis = commit({ "README.md": "start\n" }, "basis");
  if (octopus) {
    for (const zweig of ["links", "rechts"]) {
      git("checkout", "-q", "-b", zweig, basis);
      commit({ [`docs/${zweig}.md`]: `${zweig}\n` }, zweig);
    }
  }
  if (mergeDateien !== undefined) {
    git("checkout", "-q", "-b", "seite", basis);
    commit({ "docs/seite.md": "seite\n" }, "seite");
  }
  git("checkout", "-q", "-b", "pr", basis);
  let fremderCommit = commit(fremd, "fremd");
  if (octopus) {
    git("merge", "-q", "--no-edit", "links", "rechts");
    fremderCommit = git("rev-parse", "HEAD");
  }
  if (mergeDateien !== undefined) {
    git("merge", "-q", "--no-ff", "--no-commit", "seite");
    fremderCommit = commit(mergeDateien, "merge mit eigener Änderung");
  }
  git("checkout", "-q", "master");
  git("merge", "-q", "--no-ff", "--no-edit", "pr");
  const ereignisDatei = join(wurzel, "..", `ereignis-${kurz(fremderCommit)}.json`);
  writeFileSync(ereignisDatei, JSON.stringify({ pull_request: { number: PR, base: { sha: basis } } }));
  return { fremderCommit, ereignisDatei };
}

function werkzeugUmgebung(ereignisDatei, zusatz = {}) {
  return runnerUmgebung({ GITHUB_EVENT_PATH: ereignisDatei, GITHUB_REPOSITORY: REPO, GITHUB_TOKEN: "", NODE_OPTIONS: `--import=${pathToFileURL(NETZ_ATTRAPPE).href}`, ...zusatz });
}

function standAnlegen(aufbau) {
  const wurzel = join(mkdtempSync(join(ordner, "stand-")), "repo");
  execFileSync("mkdir", ["-p", wurzel]);
  return { wurzel, ...prStandBauen(wurzel, aufbau) };
}

function werkzeugStarten({ wurzel, fremderCommit, ereignisDatei }, zusatz) {
  const lauf = spawnSync(process.execPath, [WERKZEUG], { cwd: wurzel, encoding: "utf8", env: werkzeugUmgebung(ereignisDatei, zusatz) });
  return { status: lauf.status, ausgabe: `${lauf.stdout}${lauf.stderr}`, fremderCommit };
}

function werkzeugLauf(aufbau, zusatz) {
  return werkzeugStarten(standAnlegen(aufbau), zusatz);
}

test("SG-21 src-herkunft.mjs mit HERKUNFT_ORDNER meldet einen fremden Commit auf helfer/x.sh", () => {
  const { status, ausgabe, fremderCommit } = werkzeugLauf({ fremd: { "helfer/x.sh": "echo\n" } }, { HERKUNFT_ORDNER: ORDNER_DES_AUFRUFERS });
  assert.notEqual(status, 0, `erwartet: ein fremder Commit unter helfer/ ist mit HERKUNFT_ORDNER rot: ${ausgabe}`);
  assert.ok(ausgabe.includes(kurz(fremderCommit)) && ausgabe.includes("helfer/x.sh"), `erwartet: der Befund nennt Commit und helfer/x.sh: ${ausgabe}`);
});

test("SG-21 src-herkunft.mjs mit HERKUNFT_ORDNER meldet nichts für einen fremden Commit nur auf README.md oder src/x.js", () => {
  for (const pfad of ["README.md", "src/x.js"]) {
    const { status, ausgabe } = werkzeugLauf({ fremd: { [pfad]: "fremd\n" } }, { HERKUNFT_ORDNER: ORDNER_DES_AUFRUFERS });
    assert.equal(status, 0, `erwartet: ${pfad} liegt nicht in HERKUNFT_ORDNER und ist ohne Befund: ${ausgabe}`);
    assert.equal(ausgabe.trim(), "", `erwartet: keine Ausgabe für ${pfad}`);
  }
});

test("SG-21 src-herkunft.mjs: ein Octopus-Merge eines fremden Kontos ist auch mit HERKUNFT_ORDNER rot, obwohl er nur docs/ berührt", () => {
  const { status, ausgabe, fremderCommit } = werkzeugLauf({ octopus: true }, { HERKUNFT_ORDNER: ORDNER_DES_AUFRUFERS });
  assert.notEqual(status, 0, `erwartet: ein fremder Octopus-Merge ist nie prüfbar und rot: ${ausgabe}`);
  assert.ok(ausgabe.includes(`Octopus-Merge ${kurz(fremderCommit)} nicht prüfbar`), `erwartet: der Befund nennt den Octopus-Merge: ${ausgabe}`);
});

test("SG-21 src-herkunft.mjs ohne HERKUNFT_ORDNER: Prüfbereich und Befund zum Octopus-Merge wie heute", () => {
  const octopus = werkzeugLauf({ octopus: true });
  const kurzSha = kurz(octopus.fremderCommit);
  assert.notEqual(octopus.status, 0, `erwartet: ein fremder Octopus-Merge ist rot: ${octopus.ausgabe}`);
  assert.ok(octopus.ausgabe.includes(`Commit ${kurzSha} ändert src/(Octopus-Merge ${kurzSha} nicht prüfbar) und stammt nicht vom Bausystem`), `erwartet: derselbe Text wie heute: ${octopus.ausgabe}`);
  const src = werkzeugLauf({ fremd: { "src/x.js": "fremd\n" } });
  assert.notEqual(src.status, 0, `erwartet: ohne HERKUNFT_ORDNER ist src/ geprüft: ${src.ausgabe}`);
  const helfer = werkzeugLauf({ fremd: { "helfer/x.sh": "echo\n" } });
  assert.equal(helfer.status, 0, `erwartet: ohne HERKUNFT_ORDNER ist helfer/ nicht geprüft: ${helfer.ausgabe}`);
});

const OHNE_GIT_KONFIGURATION = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };

test("SG-21 src-herkunft.mjs ohne HERKUNFT_ORDNER meldet einen fremden Commit auf src/ä.ts mit dem Pfad im Klartext", () => {
  const { status, ausgabe, fremderCommit } = werkzeugLauf({ fremd: { "src/ä.ts": "fremd\n" } }, OHNE_GIT_KONFIGURATION);
  assert.notEqual(status, 0, `erwartet: ein fremder Commit auf src/ä.ts ist rot, auch mit Umlaut im Dateinamen: ${ausgabe}`);
  assert.ok(ausgabe.includes(`Commit ${kurz(fremderCommit)} ändert src/ä.ts`), `erwartet: der Befund nennt Commit und src/ä.ts: ${ausgabe}`);
});

test("SG-21 src-herkunft.mjs mit HERKUNFT_ORDNER meldet einen fremden Commit auf maschine/ä.mjs mit dem Pfad im Klartext", () => {
  const { status, ausgabe, fremderCommit } = werkzeugLauf({ fremd: { "maschine/ä.mjs": "fremd\n" } }, { ...OHNE_GIT_KONFIGURATION, HERKUNFT_ORDNER: ORDNER_DES_AUFRUFERS });
  assert.notEqual(status, 0, `erwartet: ein fremder Commit auf maschine/ä.mjs ist mit HERKUNFT_ORDNER rot, auch mit Umlaut im Dateinamen: ${ausgabe}`);
  assert.ok(ausgabe.includes(`Commit ${kurz(fremderCommit)} ändert maschine/ä.mjs`), `erwartet: der Befund nennt Commit und maschine/ä.mjs: ${ausgabe}`);
});

test("SG-21 src-herkunft.mjs: ein ungültiger Eintrag in HERKUNFT_ORDNER ist rot, damit nie still nichts geprüft wird", async (t) => {
  const stand = standAnlegen({ fremd: { "README.md": "fremd\n" } });
  for (const eintrag of UNGUELTIGE_ORDNER) {
    await t.test(`HERKUNFT_ORDNER=${JSON.stringify(eintrag)}`, () => {
      const { status, ausgabe } = werkzeugStarten(stand, { HERKUNFT_ORDNER: eintrag });
      assert.notEqual(status, 0, `erwartet: ${JSON.stringify(eintrag)} ist rot: ${ausgabe}`);
      assert.ok(ausgabe.includes("HERKUNFT_ORDNER ungültig"), `erwartet: die Meldung nennt HERKUNFT_ORDNER ungültig: ${ausgabe}`);
    });
  }
});

test("SG-21 src-herkunft.mjs: gültige Ordner in HERKUNFT_ORDNER werden geprüft, auch .github/", () => {
  for (const [gueltig, pfad] of [[ORDNER_DES_AUFRUFERS, "erweiterung/a.js"], [".github/", ".github/workflows/ci.yml"]]) {
    const innen = werkzeugLauf({ fremd: { [pfad]: "fremd\n" } }, { HERKUNFT_ORDNER: gueltig });
    assert.notEqual(innen.status, 0, `erwartet: ein fremder Commit auf ${pfad} ist mit ${gueltig} rot: ${innen.ausgabe}`);
    assert.ok(innen.ausgabe.includes(`Commit ${kurz(innen.fremderCommit)} ändert ${pfad}`), `erwartet: der Befund nennt Commit und Pfad: ${innen.ausgabe}`);
    const aussen = werkzeugLauf({ fremd: { "README.md": "fremd\n" } }, { HERKUNFT_ORDNER: gueltig });
    assert.equal(aussen.status, 0, `erwartet: ${gueltig} ist gültig und README.md liegt nicht darin: ${aussen.ausgabe}`);
  }
});

const BESONDERE_ZEICHEN = [
  ["Anführungszeichen", '"'],
  ["Backslash", "\\"],
  ["Tab", "\t"],
];

test("SG-21 src-herkunft.mjs mit HERKUNFT_ORDNER meldet einen fremden Commit auf helfer/ mit Anführungszeichen, Backslash oder Tab im Dateinamen", async (t) => {
  for (const [art, zeichen] of BESONDERE_ZEICHEN) {
    await t.test(art, () => {
      const pfad = `helfer/a${zeichen}b.sh`;
      const { status, ausgabe, fremderCommit } = werkzeugLauf({ fremd: { [pfad]: "echo\n" } }, { ...OHNE_GIT_KONFIGURATION, HERKUNFT_ORDNER: ORDNER_DES_AUFRUFERS });
      assert.notEqual(status, 0, `erwartet: ein fremder Commit auf ${JSON.stringify(pfad)} ist mit HERKUNFT_ORDNER rot, git setzt den Namen nicht in Anführungszeichen: ${ausgabe}`);
      assert.ok(ausgabe.includes(`Commit ${kurz(fremderCommit)} ändert ${pfad}`), `erwartet: der Befund nennt Commit und ${JSON.stringify(pfad)} im Klartext: ${ausgabe}`);
    });
  }
});

test("SG-21 src-herkunft.mjs ohne HERKUNFT_ORDNER meldet einen fremden Commit auf src/ mit Anführungszeichen, Backslash oder Tab im Dateinamen", async (t) => {
  for (const [art, zeichen] of BESONDERE_ZEICHEN) {
    await t.test(art, () => {
      const pfad = `src/a${zeichen}b.js`;
      const { status, ausgabe, fremderCommit } = werkzeugLauf({ fremd: { [pfad]: "fremd\n" } }, OHNE_GIT_KONFIGURATION);
      assert.notEqual(status, 0, `erwartet: ein fremder Commit auf ${JSON.stringify(pfad)} ist rot, git setzt den Namen nicht in Anführungszeichen: ${ausgabe}`);
      assert.ok(ausgabe.includes(`Commit ${kurz(fremderCommit)} ändert ${pfad}`), `erwartet: der Befund nennt Commit und ${JSON.stringify(pfad)} im Klartext: ${ausgabe}`);
    });
  }
});

test("SG-21 src-herkunft.mjs: ein fremder Commit mit Zeilenumbruch im Dateinamen unter src/ oder helfer/ ist rot", () => {
  const ohneOrdner = werkzeugLauf({ fremd: { "src/a\nb.js": "fremd\n" } }, OHNE_GIT_KONFIGURATION);
  assert.notEqual(ohneOrdner.status, 0, `erwartet: ein fremder Commit auf src/ mit Zeilenumbruch im Namen ist rot: ${ohneOrdner.ausgabe}`);
  const mitOrdner = werkzeugLauf({ fremd: { "helfer/a\nb.sh": "echo\n" } }, { ...OHNE_GIT_KONFIGURATION, HERKUNFT_ORDNER: ORDNER_DES_AUFRUFERS });
  assert.notEqual(mitOrdner.status, 0, `erwartet: ein fremder Commit auf helfer/ mit Zeilenumbruch im Namen ist mit HERKUNFT_ORDNER rot: ${mitOrdner.ausgabe}`);
});

test("SG-21 src-herkunft.mjs: ein fremder Merge-Commit, der selbst eine Datei mit Anführungszeichen im Namen anlegt, ist rot", () => {
  const mitOrdner = werkzeugLauf({ mergeDateien: { 'helfer/a"b.sh': "echo\n" } }, { ...OHNE_GIT_KONFIGURATION, HERKUNFT_ORDNER: ORDNER_DES_AUFRUFERS });
  assert.notEqual(mitOrdner.status, 0, `erwartet: ein fremder Merge mit eigener Änderung auf helfer/a"b.sh ist mit HERKUNFT_ORDNER rot: ${mitOrdner.ausgabe}`);
  assert.ok(mitOrdner.ausgabe.includes(`Commit ${kurz(mitOrdner.fremderCommit)} ändert helfer/a"b.sh`), `erwartet: der Befund nennt den Merge und helfer/a"b.sh im Klartext: ${mitOrdner.ausgabe}`);
  const ohneOrdner = werkzeugLauf({ mergeDateien: { 'src/a"b.js': "fremd\n" } }, OHNE_GIT_KONFIGURATION);
  assert.notEqual(ohneOrdner.status, 0, `erwartet: ein fremder Merge mit eigener Änderung auf src/a"b.js ist rot: ${ohneOrdner.ausgabe}`);
  assert.ok(ohneOrdner.ausgabe.includes(`Commit ${kurz(ohneOrdner.fremderCommit)} ändert src/a"b.js`), `erwartet: der Befund nennt den Merge und src/a"b.js im Klartext: ${ohneOrdner.ausgabe}`);
});

test("src-herkunft.yml hat zusätzlich workflow_call mit hermes_ref und ordner, die heutigen Auslöser bleiben", () => {
  assert.deepEqual(Object.keys(WORKFLOW.on).toSorted(), ["merge_group", "pull_request", "workflow_call"], "src-herkunft.yml hat die heutigen Auslöser und zusätzlich workflow_call");
  assert.deepEqual(WORKFLOW.on.pull_request, { types: ["opened", "reopened", "synchronize"], branches: ["master"] }, "pull_request bleibt");
  assert.deepEqual(WORKFLOW.on.merge_group, { types: ["checks_requested"] }, "merge_group bleibt");
  const eingaben = WORKFLOW.on.workflow_call?.inputs ?? {};
  assert.equal(eingaben.hermes_ref?.type, "string", "hermes_ref ist ein string");
  assert.equal(eingaben.hermes_ref?.default, "master", "hermes_ref hat den Standard master");
  assert.equal(eingaben.ordner?.type, "string", "ordner ist ein string");
  assert.equal(eingaben.ordner?.required, true, "ordner ist im Aufruf Pflicht");
});

test("src-herkunft.yml: Job src-Herkunft mit denselben Rechten, concurrency im Aufruf mit Präfix aufruf-, in hermes wie heute", () => {
  const { jobs } = WORKFLOW;
  assert.deepEqual(Object.keys(jobs), ["src-herkunft"], "src-herkunft.yml hat genau den Job src-herkunft");
  assert.equal(jobs["src-herkunft"].name, "src-Herkunft", "der Job heißt weiter src-Herkunft");
  assert.deepEqual(jobs["src-herkunft"].permissions, { contents: "read", "pull-requests": "read" }, "die Rechte des Jobs bleiben");
  const gruppe = (github, inputs) => textMitAusdruecken(WORKFLOW.concurrency.group, { github, inputs });
  assert.equal(gruppe(EREIGNISSE.pull_request, HERMES), `src-herkunft-${PR}`, "PR in hermes: src-herkunft-<PR>");
  assert.equal(gruppe(EREIGNISSE.merge_group, HERMES), "src-herkunft-kopf", "Merge-Schlange in hermes: src-herkunft-<sha>");
  assert.equal(gruppe(EREIGNISSE.pull_request, AUFRUF), `aufruf-src-herkunft-${PR}`, "PR im Aufruf: aufruf-src-herkunft-<PR>");
  assert.equal(gruppe(EREIGNISSE.merge_group, AUFRUF), "aufruf-src-herkunft-kopf", "Merge-Schlange im Aufruf: aufruf-src-herkunft-<sha>");
});

test("src-herkunft.yml: in hermes dieselben Schritte wie heute, kein zweiter Checkout", () => {
  for (const ereignis of ["pull_request", "merge_group"]) {
    for (const status of [GRUEN, ROT]) {
      const schritte = laufendeSchritte(WORKFLOW.jobs["src-herkunft"], { github: EREIGNISSE[ereignis], inputs: HERMES }, status);
      if (status === GRUEN) assert.deepEqual(schritte.map((schritt) => schritt.name), HERMES_SCHRITTE, `in hermes bei ${ereignis} laufen die heutigen Schritte`);
      for (const schritt of schritte) {
        assert.equal(istHermesCheckout(schritt), false, `in hermes bei ${ereignis} kein zweiter Checkout`);
        assert.doesNotMatch(String(schritt.run ?? ""), /RUNNER_TEMP\}?\/hermes/, `in hermes bei ${ereignis} nutzt „${schritt.name}“ keinen zweiten Checkout`);
      }
    }
  }
});

test("src-herkunft.yml im Aufruf: Werkzeug aus dem zweiten Checkout mit HERKUNFT_ORDNER aus inputs.ordner, Eingaben nur über env", () => {
  const kontext = { github: EREIGNISSE.pull_request, inputs: AUFRUF };
  const schritte = laufendeSchritte(WORKFLOW.jobs["src-herkunft"], kontext);
  const checkout = schritte.findIndex(istHermesCheckout);
  assert.ok(checkout >= 0, "im Aufruf checkt src-Herkunft sundartha/hermes ein zweites Mal aus");
  assert.equal(schritte[checkout].with.ref, "${{ inputs.hermes_ref }}", "der zweite Checkout nimmt inputs.hermes_ref");
  assert.equal(schritte[checkout].with["persist-credentials"], false, "der zweite Checkout behält keine Zugangsdaten");
  const werkzeug = schritte.findIndex((schritt) => /\$\{?RUNNER_TEMP\}?\/hermes\/tools\/src-herkunft\.mjs/.test(String(schritt.run ?? "")));
  assert.ok(werkzeug > checkout, "im Aufruf läuft src-herkunft.mjs aus $RUNNER_TEMP/hermes nach dem zweiten Checkout");
  assert.equal(umgebungVon(schritte[werkzeug], kontext).HERKUNFT_ORDNER, ORDNER_DES_AUFRUFERS, "HERKUNFT_ORDNER kommt aus inputs.ordner");
  for (const schritt of schritte) {
    assert.doesNotMatch(String(schritt.run ?? ""), WERKZEUG_DES_AUFRUFERS, `„${schritt.name}“ startet kein Werkzeug des Aufrufers`);
    assert.ok(!String(schritt.uses ?? "").startsWith("./"), `„${schritt.name}“ nutzt keine lokale Aktion des Aufrufers`);
  }
  for (const schritt of WORKFLOW.jobs["src-herkunft"].steps) assert.doesNotMatch(String(schritt.run ?? ""), EINGABE_IN_RUN, `„${schritt.name}“ nimmt Eingaben nur über env`);
});

function aufrufAusfuehren(aufbau, eingaben) {
  const platz = arbeitsplatz("src-herkunft-aufruf");
  plaetze.push(platz);
  const { fremderCommit, ereignisDatei } = prStandBauen(platz.arbeit, aufbau);
  const zusammenfassung = join(platz.ordner, "zusammenfassung.md");
  writeFileSync(zusammenfassung, "");
  const zusatzUmgebung = { ...werkzeugUmgebung(ereignisDatei), GITHUB_STEP_SUMMARY: zusammenfassung, PATH: `${platz.bin}:${process.env.PATH}` };
  const lauf = jobAusfuehren(WORKFLOW, "src-herkunft", { kontext: { github: EREIGNISSE.pull_request, inputs: { ...AUFRUF, ...eingaben } }, platz, zusatzUmgebung });
  const ausgabe = lauf.gelaufen.map(({ schritt, status, ausgabe: text }) => `${schritt.name} (${status}): ${text}`).join("\n");
  return { ...lauf, ausgabe, fremderCommit };
}

test("src-herkunft.yml im Aufruf: fremder Commit in maschine/ rot, fremder Commit nur in README.md grün", () => {
  const maschine = aufrufAusfuehren({ fremd: { "maschine/a.mjs": "fremd\n" } }, {});
  assert.ok(maschine.gelaufen.some(({ schritt }) => istHermesCheckout(schritt)), "im Aufruf läuft der zweite Checkout");
  assert.equal(maschine.rot, true, `ein fremder Commit in maschine/ macht src-Herkunft im Aufruf rot: ${maschine.ausgabe}`);
  assert.ok(maschine.ausgabe.includes(kurz(maschine.fremderCommit)), `der Befund nennt den Commit: ${maschine.ausgabe}`);
  const readme = aufrufAusfuehren({ fremd: { "README.md": "fremd\n" } }, {});
  assert.equal(readme.rot, false, `ein fremder Commit nur in README.md ist im Aufruf grün: ${readme.ausgabe}`);
});

test("src-herkunft.yml im Aufruf: ein leerer ordner ist rot, damit nie still nichts geprüft wird", () => {
  const leer = aufrufAusfuehren({ fremd: { "README.md": "fremd\n" } }, { ordner: "" });
  assert.ok(leer.gelaufen.some(({ schritt }) => istHermesCheckout(schritt)), "im Aufruf läuft der zweite Checkout");
  assert.equal(leer.rot, true, `ein leerer ordner macht src-Herkunft im Aufruf rot: ${leer.ausgabe}`);
});
