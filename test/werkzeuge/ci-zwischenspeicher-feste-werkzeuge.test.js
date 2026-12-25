import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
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
    packen(ordner, ziel) {
      mkdirSync(join(ordner, "chrome-headless-shell-linux64"), { recursive: true });
      writeFileSync(join(ordner, "chrome-headless-shell-linux64/chrome-headless-shell"), "chrome\n");
      execFileSync("zip", ["-q", "-r", ziel, "chrome-headless-shell-linux64"], { cwd: ordner });
    },
  },
  {
    aktion: FFMPEG,
    archiv: `ffmpeg-archiv/ffmpeg-${VERSION}-amd64-static.tar.xz`,
    packen(ordner, ziel) {
      mkdirSync(join(ordner, `ffmpeg-${VERSION}-amd64-static`), { recursive: true });
      writeFileSync(join(ordner, `ffmpeg-${VERSION}-amd64-static/ffmpeg`), "ffmpeg\n");
      execFileSync("tar", ["-cJf", ziel, "-C", ordner, `ffmpeg-${VERSION}-amd64-static`]);
    },
  },
];

function ladeschritt(aktion) {
  const { runs } = parse(readFileSync(resolve(WURZEL, aktion, "action.yml"), "utf8"));
  const treffer = runs.steps.filter((schritt) => /\bcurl\b/.test(schritt.run ?? ""));
  assert.equal(treffer.length, 1, `Die Aktion ${aktion} hat genau einen Schritt, der das Archiv lädt`);
  return treffer[0];
}

async function ladeschrittAusfuehren({ aktion, archiv, packen }, { imZwischenspeicher }) {
  const ordner = mkdtempSync(join(tmpdir(), "zwischenspeicher-"));
  try {
    const temp = join(ordner, "runner-temp");
    const ziel = join(temp, archiv);
    mkdirSync(dirname(ziel), { recursive: true });
    packen(join(ordner, "quelle"), ziel);
    const sha256 = createHash("sha256").update(readFileSync(ziel)).digest("hex");
    if (!imZwischenspeicher) rmSync(ziel);
    const stubs = join(ordner, "bin");
    const markierung = join(ordner, "curl-aufgerufen");
    mkdirSync(stubs);
    writeFileSync(join(stubs, "curl"), `#!/bin/sh\necho "$@" > "${markierung}"\nexit 1\n`);
    chmodSync(join(stubs, "curl"), 0o755);
    const schritt = ladeschritt(aktion);
    const umgebung = runnerUmgebung({
      ...umgebungVon(schritt, { steps: { fest: { outputs: { version: VERSION, sha256 } } } }),
      PATH: `${stubs}:${process.env.PATH}`,
      RUNNER_TEMP: temp,
      GITHUB_PATH: join(ordner, "github-path"),
      GITHUB_ENV: join(ordner, "github-env"),
    });
    const { status, ausgabe } = await bashSchritt(schritt, { cwd: ordner, umgebung });
    return { status, ausgabe, curl: existsSync(markierung) };
  } finally {
    rmSync(ordner, { recursive: true, force: true });
  }
}

test("Liegt das Archiv mit passender Prüfsumme schon im Zwischenspeicher, lädt die Aktion nichts aus dem Netz und endet grün", async () => {
  for (const eintrag of AKTIONEN) {
    const { status, ausgabe, curl } = await ladeschrittAusfuehren(eintrag, { imZwischenspeicher: true });
    assert.equal(curl, false, `${eintrag.aktion} ruft bei einem Treffer im Zwischenspeicher curl nicht auf`);
    assert.equal(status, 0, `${eintrag.aktion} endet bei einem Treffer im Zwischenspeicher grün: ${ausgabe}`);
  }
});

test("Fehlt das Archiv im Zwischenspeicher, lädt die Aktion es mit curl", async () => {
  for (const eintrag of AKTIONEN) {
    const { curl } = await ladeschrittAusfuehren(eintrag, { imZwischenspeicher: false });
    assert.equal(curl, true, `${eintrag.aktion} lädt das fehlende Archiv mit curl`);
  }
});
