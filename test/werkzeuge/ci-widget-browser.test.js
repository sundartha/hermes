import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

import { laeuft as laeuftWenn } from "../helpers/workflow-ausdruck.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const CI = readFileSync(resolve(WURZEL, ".github/workflows/ci.yml"), "utf8");
const WORKFLOW = parse(CI);
const HERMES_EINGABEN = {};
const WIDGET_JOB = "widget-browser";
const AUSWAHL_JOB = "widget-auswahl";
const CHROMIUM_ACTION = "./.github/actions/chromium";
const ACTION_ORDNER = resolve(WURZEL, ".github/actions/chromium");
const FEST = ".github/actions/chromium/fest.json";
const GOOGLE_QUELLE = "https://storage.googleapis.com/chrome-for-testing-public/";
const CHROME_FOR_TESTING_VERSION = /^\d+\.\d+\.\d+\.\d+$/;
const SHA256 = /^[0-9a-f]{64}$/i;
const SHA_PIN = /@[0-9a-f]{40}(?:\s|$)/;
const SHA = "s";
const PR_NUMMER = 7;
const TAEGLICH = /^\d{1,2} \d{1,2} \* \* \*$/;

function job(name, workflow = WORKFLOW, datei = "ci.yml") {
  const eintrag = workflow.jobs[name];
  assert.ok(eintrag, `Job ${name} fehlt in ${datei}`);
  return eintrag;
}

function jobText(name, text = CI, datei = "ci.yml") {
  const treffer = text.match(new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z0-9-]+:\\n|(?![\\s\\S]))`, "m"));
  assert.ok(treffer, `Job ${name} fehlt in ${datei}`);
  return treffer[1];
}

function alsJavaScript(ausdruck) {
  const ohneKlammer = String(ausdruck).trim().replace(/^\$\{\{([\s\S]*)\}\}$/, "$1");
  return ohneKlammer.split(/('[^']*')/).map((teil, index) => (index % 2 ? teil : teil.replace(/\.(?=[A-Za-z_])/g, "?."))).join("");
}

function auswerten(ausdruck, github) {
  const funktionen = { always: () => true, success: () => true, failure: () => false, cancelled: () => false, contains: (liste, wert) => String(liste ?? "").includes(wert), startsWith: (text, anfang) => String(text ?? "").startsWith(anfang) };
  return new Function("github", "inputs", ...Object.keys(funktionen), `return ${alsJavaScript(ausdruck)};`)(github, HERMES_EINGABEN, ...Object.values(funktionen));
}

function laeuft(name, github) {
  const bedingung = job(name).if;
  return bedingung === undefined ? true : Boolean(auswerten(bedingung, github));
}

function gruppe(github) {
  const teile = WORKFLOW.concurrency.group.split(/\$\{\{|\}\}/);
  return teile.map((teil, index) => (index % 2 ? String(auswerten(teil, github) ?? "") : teil)).join("");
}

const EREIGNISSE = {
  pullRequest: (aktion) => ({ event_name: "pull_request", sha: SHA, ref: `refs/pull/${PR_NUMMER}/merge`, event: { action: aktion, pull_request: { number: PR_NUMMER } } }),
  mergeGroup: { event_name: "merge_group", sha: SHA, ref: "refs/heads/gh-readonly-queue/master/pr-7", event: { action: "checks_requested" } },
  push: { event_name: "push", sha: SHA, ref: "refs/heads/master", event: {} },
  schedule: { event_name: "schedule", sha: SHA, ref: "refs/heads/master", event: { schedule: "41 3 * * *" } },
};

function schritte(name) {
  return job(name).steps ?? [];
}

function schrittIndex(name, passt) {
  return schritte(name).findIndex(passt);
}

function actionText() {
  const pfad = ["action.yml", "action.yaml"].map((datei) => resolve(ACTION_ORDNER, datei)).find((datei) => existsSync(datei));
  assert.ok(pfad, `Die Einrichtung des festen Chromium liegt als Action unter ${CHROMIUM_ACTION}`);
  return readFileSync(pfad, "utf8");
}

function werteIn(wert) {
  if (wert !== null && typeof wert === "object") return Object.values(wert).flatMap(werteIn);
  return [wert];
}

function festeWerte() {
  const pfad = resolve(WURZEL, FEST);
  assert.ok(existsSync(pfad), `Version und Prüfsumme stehen in ${FEST}`);
  const werte = werteIn(JSON.parse(readFileSync(pfad, "utf8"))).filter((wert) => typeof wert === "string");
  return { versionen: werte.filter((wert) => CHROME_FOR_TESTING_VERSION.test(wert)), pruefsummen: werte.filter((wert) => SHA256.test(wert)) };
}

function dateienMit(text) {
  const ausgabe = execFileSync("git", ["grep", "--untracked", "-l", "-F", text], { cwd: WURZEL, encoding: "utf8" }).trim();
  return ausgabe === "" ? [] : ausgabe.split("\n");
}

test("Der Widget-Job richtet das feste Chromium ein, bevor er die Auswahl mit --chrome-pruefen und --ohne-ueberspringen ausführt", () => {
  const einrichtung = schrittIndex(WIDGET_JOB, (schritt) => schritt.uses === CHROMIUM_ACTION);
  const testlauf = schrittIndex(WIDGET_JOB, (schritt) => /\bnpm test\b/.test(schritt.run ?? ""));
  assert.ok(einrichtung >= 0, `Der Widget-Job ruft ${CHROMIUM_ACTION} auf`);
  assert.ok(testlauf > einrichtung, "Der Widget-Job startet npm test erst nach der Einrichtung");
  const lauf = schritte(WIDGET_JOB)[testlauf].run;
  assert.match(lauf, /--ohne-ueberspringen/, "Ein übersprungener Widget-Test macht den Widget-Job rot");
  assert.match(lauf, /--chrome-pruefen/, "Der Schritt, der die Browsertests startet, prüft das Chromium selbst");
  assert.match(jobText(AUSWAHL_JOB), /node tools\/pruefen\.mjs widget-browser\b/, "Die Dateien kommen aus der Auswahl widget-browser, gerechnet im Job widget-auswahl");
});

test("Die Widget-Auswahl vergleicht gegen den Elternteil des Merge-Commits und hat die ganze Historie", () => {
  const checkout = schritte(AUSWAHL_JOB).find((schritt) => String(schritt.uses ?? "").startsWith("actions/checkout@"));
  assert.ok(checkout, "Die Widget-Auswahl checkt das Repo aus");
  assert.equal(checkout.with?.["fetch-depth"], 0, "fetch-depth: 0, damit die Basis da ist");
  assert.match(jobText(AUSWAHL_JOB), /git rev-parse HEAD\^1/, "Basis am PR ist HEAD^1 wie in pruefungen");
});

test("Der Widget-Job, die Widget-Auswahl und die Chromium-Action nutzen keine Geheimnisse, keine Schreibrechte und nur per SHA gepinnte Actions", () => {
  const texte = [jobText(WIDGET_JOB), jobText(AUSWAHL_JOB), actionText()];
  for (const text of texte) {
    assert.doesNotMatch(text, /secrets\./, "keine Geheimnisse");
    assert.doesNotMatch(text, /persist-credentials:\s*true/, "keine gespeicherten Zugangsdaten");
    for (const [, ziel] of text.matchAll(/uses:\s*(\S+)/g)) {
      assert.ok(ziel.startsWith("./") || SHA_PIN.test(`${ziel} `), `Action ohne SHA-Pin: ${ziel}`);
    }
  }
  const rechte = job(WIDGET_JOB).permissions;
  if (rechte !== undefined) assert.deepEqual(rechte, { contents: "read" }, "höchstens contents: read");
  const checkout = schritte(WIDGET_JOB).find((schritt) => String(schritt.uses ?? "").startsWith("actions/checkout@"));
  assert.equal(checkout?.with?.["persist-credentials"], false, "persist-credentials: false");
  assert.deepEqual(job(AUSWAHL_JOB).permissions, { contents: "read", actions: "read" }, "Die Widget-Auswahl darf nur lesen, actions: read für die Dauern des letzten Laufs");
  const auswahlCheckout = schritte(AUSWAHL_JOB).find((schritt) => String(schritt.uses ?? "").startsWith("actions/checkout@"));
  assert.equal(auswahlCheckout?.with?.["persist-credentials"], false, "persist-credentials: false in der Widget-Auswahl");
});

test("Chrome for Testing kommt in fester Version aus der Google-Quelle und wird gegen die Prüfsumme geprüft, auch aus dem Zwischenspeicher", () => {
  const { versionen, pruefsummen } = festeWerte();
  assert.equal(versionen.length, 1, `${FEST} nennt genau eine Version, gefunden: ${versionen.join(", ")}`);
  assert.equal(pruefsummen.length, 1, `${FEST} nennt genau eine SHA-256-Prüfsumme, gefunden: ${pruefsummen.join(", ")}`);
  const action = actionText();
  assert.ok(action.includes(GOOGLE_QUELLE), `Die Action lädt aus ${GOOGLE_QUELLE}`);
  assert.match(action, /linux64/, "Die Action lädt die Fassung linux64");
  assert.match(action, /chrome-headless-shell/, "Die Action lädt chrome-headless-shell");
  for (const [adresse] of action.matchAll(/https?:\/\/\S+/g)) {
    assert.ok(adresse.startsWith(GOOGLE_QUELLE), `Nur die offizielle Google-Quelle ist erlaubt, gefunden: ${adresse}`);
  }
  const pruefschritte = (parse(action).runs?.steps ?? []).filter((schritt) => /sha256sum|shasum -a 256/.test(schritt.run ?? ""));
  assert.ok(pruefschritte.length > 0, "Ein Schritt der Action prüft die SHA-256-Prüfsumme");
  for (const schritt of pruefschritte) {
    assert.doesNotMatch(String(schritt.if ?? ""), /cache-hit/, "Die Prüfsumme wird auch nach dem Laden aus dem Zwischenspeicher geprüft");
  }
});

test("Version und Prüfsumme des festen Chromium stehen an genau einer Stelle im Repo", () => {
  const { versionen, pruefsummen } = festeWerte();
  for (const wert of [...versionen, ...pruefsummen]) {
    assert.deepEqual(dateienMit(wert), [FEST], `${wert} steht nur in ${FEST}`);
  }
});

test("CI wartet auf den Widget-Job und die Widget-Auswahl und lässt beide nie als übersprungen zu", () => {
  const needs = [job("ci").needs].flat();
  const sammel = schritte("ci").find((schritt) => schritt.name === "Alle Pflicht-Jobs erfolgreich");
  assert.ok(sammel, "Schritt „Alle Pflicht-Jobs erfolgreich“ fehlt");
  for (const name of [WIDGET_JOB, AUSWAHL_JOB]) {
    assert.ok(needs.includes(name), `${name} steht in needs von ci`);
    assert.doesNotMatch(sammel.run, new RegExp(`\\.key != "${name}"`), `Ein übersprungener Job ${name} ist rot`);
  }
  assert.equal(Object.hasOwn(sammel.env ?? {}, "TEXT_LAUF"), false, "Es gibt keinen Textlauf mehr, der übersprungene Jobs zulässt");
  for (const aktion of ["opened", "synchronize", "reopened"]) {
    assert.equal(laeuft(WIDGET_JOB, EREIGNISSE.pullRequest(aktion)), true, `Widget-Job läuft bei pull_request ${aktion}`);
  }
  assert.equal(laeuft(WIDGET_JOB, EREIGNISSE.mergeGroup), true, "Widget-Job läuft in der Merge-Queue");
  assert.equal(laeuft(WIDGET_JOB, EREIGNISSE.push), false, "Ein Push auf master startet keine Widget-Browsertests");
  assert.equal(laeuft("lastlauf", EREIGNISSE.push), false, "Ein Push auf master startet auch keinen Lastlauf mehr, derselbe Commit lief schon in der Merge-Queue");
});

test("Einmal täglich laufen auf master nur die Widget-Auswahl und der Widget-Job, in einer eigenen Gruppe neben dem Push-Lauf desselben Commits", () => {
  const plan = [WORKFLOW.on.schedule ?? []].flat();
  assert.equal(plan.length, 1, "ci.yml hat genau einen Auslöser schedule");
  assert.match(plan[0].cron, TAEGLICH, `Der Tageslauf läuft einmal täglich, cron: ${plan[0].cron}`);
  assert.deepEqual(WORKFLOW.on.push, { branches: ["master"] }, "push bleibt unverändert");
  assert.deepEqual(WORKFLOW.on.pull_request, { branches: ["master"], types: ["opened", "synchronize", "reopened"] }, "pull_request startet nur bei opened, synchronize und reopened, nicht bei geändertem Text");
  assert.deepEqual(WORKFLOW.on.merge_group, { types: ["checks_requested"] }, "merge_group bleibt unverändert");
  const imTageslauf = Object.keys(WORKFLOW.jobs).filter((name) => laeuft(name, EREIGNISSE.schedule));
  assert.deepEqual([...imTageslauf].sort(), [AUSWAHL_JOB, WIDGET_JOB].sort(), "Im Tageslauf starten nur die Widget-Auswahl und der Widget-Job");
  assert.notEqual(gruppe(EREIGNISSE.schedule), gruppe(EREIGNISSE.push), "Tageslauf und Push-Lauf desselben Commits verdrängen sich nicht");
  assert.equal(gruppe(EREIGNISSE.push), `ci-${SHA}`, "Die Gruppe des Push-Laufs bleibt unverändert");
  assert.equal(gruppe(EREIGNISSE.pullRequest("synchronize")), `ci-${PR_NUMMER}`, "Die Gruppe des PR-Laufs bleibt unverändert");
  assert.equal(String(WORKFLOW.concurrency.group).includes("-text"), false, "Es gibt keine eigene Gruppe für einen Textlauf mehr");
});

test("tests bekommt seine Dateien aus der Liste von verteilung, in der die Widget-Browserdateien fehlen, und richtet kein Chromium ein", () => {
  const lauf = schritte("tests").find((schritt) => /\bnpm test\b/.test(schritt.run ?? ""))?.run ?? "";
  assert.ok([job("tests").needs].flat().includes("verteilung"), "tests nimmt die Teile von verteilung");
  assert.match(jobText("verteilung"), /node tools\/testverteilung\.mjs\b/, "verteilung bildet die Liste mit tools/testverteilung.mjs, ohne die Widget-Browserdateien");
  assert.doesNotMatch(lauf, /NR % 12/, "tests kennt die Aufteilung NR % 12 nicht mehr");
  assert.doesNotMatch(lauf, /widget-browser/, "tests wählt die Dateien nicht mehr selbst aus, die Widget-Browserdateien fehlen schon in der Liste");
  assert.ok(!jobText("tests").includes(CHROMIUM_ACTION), "tests richtet kein Chromium ein");
});

const CHROMIUM_IN_PR_JOBS = [
  { name: "wiederholung", schritt: "tests" },
  { name: "mutation", schritt: "src" },
];

test("Nur die Widget-Auswahl fragt pruefen.mjs widget-browser, ob die Änderung betroffen ist", () => {
  for (const name of Object.keys(WORKFLOW.jobs).filter((eintrag) => eintrag !== AUSWAHL_JOB)) {
    assert.doesNotMatch(jobText(name), /tools\/pruefen\.mjs widget-browser\b/, `Job ${name} rechnet die Betroffenheit selbst aus, statt sie von ${AUSWAHL_JOB} zu nehmen`);
    for (const schritt of schritte(name)) {
      assert.notEqual(schritt.name, "Betrifft die Änderung die Widget-Browsertests?", `Job ${name} hat noch den eigenen Schritt „${schritt.name}“`);
    }
  }
});

test("wiederholung und mutation richten das feste Chromium genau dann ein, wenn die Widget-Auswahl betroffen meldet und der Job etwas zu tun hat", () => {
  for (const { name, schritt } of CHROMIUM_IN_PR_JOBS) {
    assert.ok([job(name).needs].flat().includes(AUSWAHL_JOB), `${name} wartet auf ${AUSWAHL_JOB} und nimmt von dort, ob die Änderung betroffen ist`);
    const chromium = schritte(name).filter((eintrag) => eintrag.uses === CHROMIUM_ACTION || /testbaenke-run\.mjs chrome-pruefen/.test(eintrag.run ?? ""));
    assert.equal(chromium.length, 2, `${name} richtet das feste Chromium ein und prüft es`);
    for (const geaendert of [undefined, "ja"]) {
      for (const betroffen of ["true", "false"]) {
        const kontext = {
          github: EREIGNISSE.pullRequest("synchronize"),
          inputs: HERMES_EINGABEN,
          needs: { [AUSWAHL_JOB]: { result: "success", outputs: { betroffen } } },
          steps: { [schritt]: { outputs: geaendert ? { geaendert } : {} } },
        };
        const erwartet = geaendert === "ja" && betroffen === "true";
        for (const eintrag of chromium) {
          assert.equal(laeuftWenn(eintrag.if, kontext), erwartet, `${name}, Schritt „${eintrag.name}“ bei geändert=${geaendert ?? "leer"}, ${AUSWAHL_JOB} betroffen=${betroffen}: läuft ${erwartet}`);
        }
      }
    }
  }
});

const FFMPEG_ACTION = "./.github/actions/ffmpeg";
const FFMPEG_ORDNER = resolve(WURZEL, ".github/actions/ffmpeg");
const FFMPEG_FEST = ".github/actions/ffmpeg/fest.json";
const FFMPEG_QUELLE = "https://johnvansickle.com/ffmpeg/old-releases/";
const FFMPEG_VERSION = /^\d+\.\d+(?:\.\d+)?$/;

function ffmpegActionText() {
  const pfad = ["action.yml", "action.yaml"].map((datei) => resolve(FFMPEG_ORDNER, datei)).find((datei) => existsSync(datei));
  assert.ok(pfad, `Die Einrichtung des festen ffmpeg liegt als Action unter ${FFMPEG_ACTION}`);
  return readFileSync(pfad, "utf8");
}

function ffmpegSchritte() {
  return parse(ffmpegActionText()).runs?.steps ?? [];
}

function ffmpegFesteWerte() {
  const pfad = resolve(WURZEL, FFMPEG_FEST);
  assert.ok(existsSync(pfad), `Version und Prüfsumme von ffmpeg stehen in ${FFMPEG_FEST}`);
  const werte = werteIn(JSON.parse(readFileSync(pfad, "utf8"))).filter((wert) => typeof wert === "string");
  return { versionen: werte.filter((wert) => FFMPEG_VERSION.test(wert)), pruefsummen: werte.filter((wert) => SHA256.test(wert)) };
}

function githubDateien() {
  const ausgabe = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", ".github"], { cwd: WURZEL, encoding: "utf8" }).trim();
  return ausgabe === "" ? [] : ausgabe.split("\n").filter((datei) => existsSync(resolve(WURZEL, datei)));
}

test("Kein Workflow und keine Action installiert ffmpeg über apt-get, der Widget-Job richtet das feste ffmpeg vor npm test ein", () => {
  for (const datei of githubDateien().filter((name) => /\.ya?ml$/.test(name))) {
    const text = readFileSync(resolve(WURZEL, datei), "utf8");
    for (const zeile of text.split("\n").filter((z) => /apt(-get)?\s/.test(z))) {
      assert.doesNotMatch(zeile, /ffmpeg/, `${datei} installiert ffmpeg über apt: ${zeile.trim()}`);
    }
  }
  const einrichtung = schrittIndex(WIDGET_JOB, (schritt) => schritt.uses === FFMPEG_ACTION);
  const testlauf = schrittIndex(WIDGET_JOB, (schritt) => /\bnpm test\b/.test(schritt.run ?? ""));
  assert.ok(einrichtung >= 0, `Der Widget-Job ruft ${FFMPEG_ACTION} auf`);
  assert.ok(testlauf > einrichtung, "Der Widget-Job startet npm test erst, wenn ffmpeg eingerichtet ist");
  const schritt = schritte(WIDGET_JOB)[einrichtung];
  assert.equal(String(schritt.if ?? ""), String(schritte(WIDGET_JOB)[testlauf].if ?? ""), "ffmpeg wird genau dann eingerichtet, wenn die Widget-Browsertests laufen");
  assert.equal(Object.hasOwn(schritt, "continue-on-error"), false, "Fällt die Einrichtung von ffmpeg aus, wird der Widget-Job rot");
});

test("ffmpeg kommt in fester Version aus old-releases und wird gegen die Prüfsumme geprüft, auch aus dem Zwischenspeicher, und ein Ausfall der Quelle macht rot", () => {
  const { versionen, pruefsummen } = ffmpegFesteWerte();
  assert.equal(versionen.length, 1, `${FFMPEG_FEST} nennt genau eine Version, gefunden: ${versionen.join(", ")}`);
  assert.equal(pruefsummen.length, 1, `${FFMPEG_FEST} nennt genau eine SHA-256-Prüfsumme, gefunden: ${pruefsummen.join(", ")}`);
  const action = ffmpegActionText();
  const adressen = [...action.matchAll(/https?:\/\/[^\s"']+/g)].map(([adresse]) => adresse);
  assert.ok(adressen.length > 0, "Die Action lädt ffmpeg von einer festen Adresse");
  for (const adresse of adressen) {
    assert.ok(adresse.startsWith(FFMPEG_QUELLE), `Nur ${FFMPEG_QUELLE} ist erlaubt, dort bleiben Versionen dauerhaft liegen; gefunden: ${adresse}`);
  }
  const schritte = ffmpegSchritte();
  assert.ok(schritte.some((schritt) => String(schritt.uses ?? "").startsWith("actions/cache@")), "Das Archiv kommt aus dem Zwischenspeicher");
  const pruefschritte = schritte.filter((schritt) => /sha256sum|shasum -a 256/.test(schritt.run ?? ""));
  assert.ok(pruefschritte.length > 0, "Ein Schritt der Action prüft die SHA-256-Prüfsumme");
  for (const schritt of pruefschritte) {
    assert.doesNotMatch(String(schritt.if ?? ""), /cache-hit/, "Die Prüfsumme wird auch nach dem Laden aus dem Zwischenspeicher geprüft");
  }
  const ladeschritte = schritte.filter((schritt) => /\bcurl\b/.test(schritt.run ?? ""));
  assert.ok(ladeschritte.length > 0, "Ein Schritt der Action lädt das Archiv mit curl");
  for (const schritt of ladeschritte) {
    assert.match(schritt.run, /set -euo pipefail/, "Der Ladeschritt bricht bei jedem Fehler ab");
    for (const [aufruf] of schritt.run.matchAll(/\bcurl\b[^\n]*/g)) {
      assert.match(aufruf, /\s(?:-[a-zA-Z]*f[a-zA-Z]*|--fail)\b/, `curl ohne -f meldet einen HTTP-Fehler der Quelle nicht: ${aufruf.trim()}`);
    }
  }
  for (const schritt of schritte) {
    assert.equal(Object.hasOwn(schritt, "continue-on-error"), false, `Schritt „${schritt.name}“ darf einen Ausfall nicht überspielen`);
  }
});

test("Version und Prüfsumme des festen ffmpeg stehen an genau einer Stelle", () => {
  const { versionen, pruefsummen } = ffmpegFesteWerte();
  for (const wert of pruefsummen) {
    assert.deepEqual(dateienMit(wert), [FFMPEG_FEST], `${wert} steht nur in ${FFMPEG_FEST}`);
  }
  for (const wert of versionen) {
    const mitVersion = githubDateien().filter((datei) => readFileSync(resolve(WURZEL, datei), "utf8").includes(wert));
    assert.deepEqual(mitVersion, [FFMPEG_FEST], `Die ffmpeg-Version ${wert} steht unter .github nur in ${FFMPEG_FEST}`);
  }
});

function encoderPruefungAusfuehren(encoderZeilen, fuellzeilen = 0) {
  const schritt = ffmpegSchritte().find((eintrag) => /libvpx-vp9/.test(eintrag.run ?? ""));
  assert.ok(schritt, "Ein Schritt der Action prüft, dass ffmpeg den Encoder libvpx-vp9 hat");
  const ordner = mkdtempSync(join(tmpdir(), "ffmpeg-attrappe-"));
  try {
    const bin = join(ordner, "bin");
    mkdirSync(bin);
    const zeilen = encoderZeilen.map((zeile) => `echo ${JSON.stringify(zeile)}`).join("\n");
    writeFileSync(
      join(bin, "ffmpeg"),
      `#!/usr/bin/env bash\nset -e\nif [[ " $* " == *" -encoders "* ]]; then\n${zeilen}\nfor ((i=0;i<${fuellzeilen};i++)); do echo " V..... fuell$i            Füllzeile"; done\nelse\necho "ffmpeg version 6.0.1-static https://johnvansickle.com/ffmpeg/"\necho "built with gcc"\nfi\n`,
    );
    chmodSync(join(bin, "ffmpeg"), 0o755);
    const skript = join(ordner, "schritt.sh");
    writeFileSync(skript, schritt.run);
    const ergebnis = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", skript], {
      cwd: ordner,
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: ordner, GITHUB_PATH: join(ordner, "github_path"), GITHUB_ENV: join(ordner, "github_env"), GITHUB_OUTPUT: join(ordner, "github_output"), GITHUB_ACTION_PATH: FFMPEG_ORDNER },
    });
    return ergebnis.status;
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

test("Die ffmpeg-Action wird rot, wenn ffmpeg den Encoder libvpx-vp9 nicht hat, und bleibt grün, wenn er da ist", () => {
  const kopf = ["Encoders:", " V..... = Video", " ------"];
  assert.notEqual(encoderPruefungAusfuehren([...kopf, " V....D libx264              libx264 H.264", " V....D libvpx               libvpx VP8"]), 0, "Ohne libvpx-vp9 ist die Einrichtung rot");
  assert.equal(encoderPruefungAusfuehren([...kopf, " V....D libvpx-vp9           libvpx VP9 (codec vp9)"]), 0, "Mit libvpx-vp9 ist die Einrichtung grün");
  assert.equal(encoderPruefungAusfuehren([...kopf, " V....D libvpx-vp9           libvpx VP9 (codec vp9)"], 200000), 0, "Auch bei langer Encoder-Liste bleibt die Einrichtung grün, ein früh beendetes grep darf ffmpeg nicht abbrechen");
});

test("Die ffmpeg-Action nutzt keine Geheimnisse, keine gespeicherten Zugangsdaten und nur per SHA gepinnte Actions", () => {
  const text = ffmpegActionText();
  assert.doesNotMatch(text, /secrets\./, "keine Geheimnisse");
  assert.doesNotMatch(text, /persist-credentials:\s*true/, "keine gespeicherten Zugangsdaten");
  for (const [, ziel] of text.matchAll(/uses:\s*(\S+)/g)) {
    assert.ok(ziel.startsWith("./") || SHA_PIN.test(`${ziel} `), `Action ohne SHA-Pin: ${ziel}`);
  }
});
