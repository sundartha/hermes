import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

import { AUFRUF_EINGABEN, EREIGNISSE, bashSchritt, laeuft, runnerUmgebung, umgebungVon, workflow } from "../helpers/workflow-ausdruck.js";

const WURZEL = resolve(import.meta.dirname, "../..");
const WORKFLOW = workflow("ci.yml");
const HERMES = {};
const CHROMIUM = "./.github/actions/chromium";
const FFMPEG = "./.github/actions/ffmpeg";
const SHA_PIN = /^actions\/checkout@[0-9a-f]{40}$/;
const HOECHSTE_FRIST = 10;
const VERSION = "1.2.3";

function laeuftIn(name, github, inputs) {
  return laeuft(WORKFLOW.jobs[name].if, { github, inputs, needs: {} });
}

function nutzt(job, aktion) {
  return (job.steps ?? []).some((schritt) => schritt.uses === aktion);
}

function speicherJobs() {
  return Object.entries(WORKFLOW.jobs).filter(([name, job]) => laeuftIn(name, EREIGNISSE.push, HERMES) && nutzt(job, CHROMIUM) && nutzt(job, FFMPEG));
}

function speicherJob() {
  const treffer = speicherJobs();
  assert.equal(treffer.length, 1, "Bei einem Push auf master läuft in ci.yml genau ein Job, der das feste Chromium und das feste ffmpeg einrichtet und so ihre Einträge im Zwischenspeicher von master anlegt");
  return treffer[0];
}

test("Bei einem Push auf master richtet genau ein Job nur das feste Chromium und das feste ffmpeg ein, ohne Tests, npm oder eigene Befehle", () => {
  const [name, job] = speicherJob();
  const schritte = job.steps;
  assert.equal(schritte.length, 3, `Job ${name} hat genau drei Schritte: Checkout, Chromium, ffmpeg`);
  assert.match(String(schritte[0].uses), SHA_PIN, `Job ${name} holt den Stand mit actions/checkout, per SHA gepinnt`);
  assert.equal(schritte[0].with?.["persist-credentials"], false, `Job ${name} behält das Token nach dem Checkout nicht`);
  assert.equal(schritte[1].uses, CHROMIUM, `Job ${name} richtet danach das feste Chromium über die Aktion ein`);
  assert.equal(schritte[2].uses, FFMPEG, `Job ${name} richtet danach das feste ffmpeg über die Aktion ein`);
  assert.ok(schritte.every((schritt) => schritt.run === undefined), `Job ${name} führt keinen eigenen Befehl aus, also weder npm ci noch Tests`);
  assert.equal(job.services, undefined, `Job ${name} startet keine Dienste wie Postgres`);
});

test("Der Job für den Zwischenspeicher läuft nicht bei PR, Merge-Schlange und Tageslauf und nie, wenn ein anderes Repo ci.yml aufruft", () => {
  const [name] = speicherJob();
  for (const ereignis of ["pull_request", "merge_group", "schedule"]) {
    assert.equal(laeuftIn(name, EREIGNISSE[ereignis], HERMES), false, `Job ${name} läuft in hermes bei ${ereignis} nicht`);
  }
  for (const [ereignis, github] of Object.entries(EREIGNISSE)) {
    assert.equal(laeuftIn(name, github, AUFRUF_EINGABEN), false, `Job ${name} läuft nicht, wenn ein anderes Repo ci.yml bei ${ereignis} aufruft`);
  }
});

test("Der Sammeljob CI wartet nicht auf den Job für den Zwischenspeicher, und der Job hängt von keinem anderen ab", () => {
  const [name, job] = speicherJob();
  assert.equal(job.needs, undefined, `Job ${name} wartet auf keinen anderen Job`);
  for (const [anderer, eintrag] of Object.entries(WORKFLOW.jobs)) {
    assert.ok(![eintrag.needs ?? []].flat().includes(name), `Job ${anderer} wartet nicht auf ${name}, sonst verlängert er PR- oder Schlangenläufe`);
  }
});

test("Der Job für den Zwischenspeicher darf nur lesen, nutzt keine Geheimnisse und hat höchstens 10 Minuten", () => {
  const [name, job] = speicherJob();
  assert.deepEqual(job.permissions, { contents: "read" }, `Job ${name} hat nur contents: read`);
  assert.ok(!JSON.stringify(job).includes("secrets."), `Job ${name} nutzt keine Geheimnisse`);
  assert.ok(Number.isInteger(job["timeout-minutes"]) && job["timeout-minutes"] <= HOECHSTE_FRIST, `Job ${name} hat eine Frist von höchstens ${HOECHSTE_FRIST} Minuten`);
});

const AKTIONEN = [
  {
    aktion: CHROMIUM,
    archiv: "chrome-for-testing-zip/chrome-headless-shell-linux64.zip",
    packen(ordner, ziel, inhalt) {
      mkdirSync(join(ordner, "chrome-headless-shell-linux64"), { recursive: true });
      writeFileSync(join(ordner, "chrome-headless-shell-linux64/chrome-headless-shell"), inhalt);
      execFileSync("zip", ["-q", "-r", ziel, "chrome-headless-shell-linux64"], { cwd: ordner });
    },
  },
  {
    aktion: FFMPEG,
    archiv: `ffmpeg-archiv/ffmpeg-${VERSION}-amd64-static.tar.xz`,
    packen(ordner, ziel, inhalt) {
      mkdirSync(join(ordner, `ffmpeg-${VERSION}-amd64-static`), { recursive: true });
      writeFileSync(join(ordner, `ffmpeg-${VERSION}-amd64-static/ffmpeg`), inhalt);
      execFileSync("tar", ["-cJf", ziel, "-C", ordner, `ffmpeg-${VERSION}-amd64-static`]);
    },
  },
];

function ladeschritt(aktion) {
  const { runs } = parse(readFileSync(resolve(WURZEL, aktion, "action.yml"), "utf8"));
  const treffer = runs.steps.filter((schritt) => /\bcurl\b/.test(schritt.run ?? ""));
  assert.equal(treffer.length, 1, `Die Aktion ${aktion} hat genau einen Schritt, der das Archiv lädt`);
  assert.equal(treffer[0].if, undefined, `Der Ladeschritt von ${aktion} prüft die Prüfsumme und läuft deshalb immer, auch bei einem Treffer im Zwischenspeicher`);
  return treffer[0];
}

function curlAttrappe(markierung, geladen) {
  const liefern = geladen === undefined ? "exit 22" : `cp "${geladen}" "$ziel"`;
  return `#!/usr/bin/env bash\ntouch "${markierung}"\nwhile [ $# -gt 0 ]; do\n  if [ "$1" = "-o" ]; then ziel="$2"; fi\n  shift\ndone\n${liefern}\n`;
}

async function ladeschrittAusfuehren({ aktion, archiv, packen }, { imZwischenspeicher, imNetz }) {
  const ordner = mkdtempSync(join(tmpdir(), "zwischenspeicher-"));
  try {
    const archive = {};
    for (const art of ["echt", "veraendert"]) {
      archive[art] = join(ordner, `${art}-${basename(archiv)}`);
      packen(join(ordner, `quelle-${art}`), archive[art], `${art}\n`);
    }
    const temp = join(ordner, "runner-temp");
    mkdirSync(dirname(join(temp, archiv)), { recursive: true });
    if (imZwischenspeicher) copyFileSync(archive[imZwischenspeicher], join(temp, archiv));
    const stubs = join(ordner, "bin");
    const markierung = join(ordner, "curl-aufgerufen");
    mkdirSync(stubs);
    writeFileSync(join(stubs, "curl"), curlAttrappe(markierung, archive[imNetz]));
    chmodSync(join(stubs, "curl"), 0o755);
    const sha256 = createHash("sha256").update(readFileSync(archive.echt)).digest("hex");
    const schritt = ladeschritt(aktion);
    const umgebung = runnerUmgebung({
      ...umgebungVon(schritt, { steps: { fest: { outputs: { version: VERSION, sha256 } } } }),
      PATH: `${stubs}:${process.env.PATH}`,
      RUNNER_TEMP: temp,
      GITHUB_PATH: join(ordner, "github-path"),
      GITHUB_ENV: join(ordner, "github-env"),
    });
    const { status, ausgabe } = await bashSchritt(schritt, { cwd: ordner, umgebung });
    return { gruen: status === 0, ausgabe, curl: existsSync(markierung) };
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

const LADEFAELLE = [
  ["Liegt das echte Archiv im Zwischenspeicher, wird nichts geladen und der Schritt ist grün", { imZwischenspeicher: "echt" }, { gruen: true, curl: false }],
  ["Fehlt das Archiv im Zwischenspeicher, wird es geladen und der Schritt ist grün", { imNetz: "echt" }, { gruen: true, curl: true }],
  ["Liegt ein verändertes Archiv mit falscher Prüfsumme im Zwischenspeicher, ist der Schritt rot", { imZwischenspeicher: "veraendert" }, { gruen: false, curl: false }],
  ["Kommt ein verändertes Archiv mit falscher Prüfsumme aus dem Netz, ist der Schritt rot", { imNetz: "veraendert" }, { gruen: false, curl: true }],
  ["Scheitert der Download, ist der Schritt rot", {}, { gruen: false, curl: true }],
];

for (const eintrag of AKTIONEN) {
  for (const [name, lage, erwartet] of LADEFAELLE) {
    test(`${basename(eintrag.aktion)}: ${name}`, async () => {
      const { ausgabe, ...ergebnis } = await ladeschrittAusfuehren(eintrag, lage);
      assert.deepEqual(ergebnis, erwartet, ausgabe);
    });
  }
}
