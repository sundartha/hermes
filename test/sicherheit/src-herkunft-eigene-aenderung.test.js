import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const WERKZEUG = new URL("../../tools/src-herkunft.mjs", import.meta.url);
const ZEILEN = ["eins", "zwei", "drei", "vier", "fuenf", "sechs", "sieben", "acht"];

async function eigeneDateienIn(ordner, sha) {
  assert.ok(existsSync(WERKZEUG), "erwartet: tools/src-herkunft.mjs bestimmt die eigene Änderung eines Commits");
  const { eigeneDateien } = await import("../../tools/src-herkunft.mjs");
  const altCwd = process.cwd();
  process.chdir(ordner);
  try {
    return eigeneDateien(sha);
  } finally {
    process.chdir(altCwd);
  }
}

function probeRepo() {
  const ordner = mkdtempSync(join(tmpdir(), "src-herkunft-"));
  const git = (...argumente) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...argumente], { cwd: ordner, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const schreibe = (pfad, zeilen) => {
    mkdirSync(join(ordner, pfad, ".."), { recursive: true });
    writeFileSync(join(ordner, pfad), `${zeilen.join("\n")}\n`);
  };
  const commit = (nachricht) => {
    git("add", "-A");
    git("commit", "-q", "-m", nachricht);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "master");
  schreibe("src/gate.js", ZEILEN);
  schreibe("src/weg.js", ["weg"]);
  schreibe("src/alt.js", ["alt"]);
  schreibe("docs/x.md", ["doku"]);
  commit("start");
  return { ordner, git, schreibe, commit };
}

function mitZeile(index, text) {
  return ZEILEN.map((zeile, i) => (i === index ? text : zeile));
}

function nurSrc(dateien) {
  return dateien.filter((pfad) => pfad.startsWith("src/"));
}

test("SG-21 sauberer Merge, bei dem beide Seiten dieselbe src/-Datei geändert haben, ändert src/ nicht selbst", async () => {
  const { ordner, git, schreibe, commit } = probeRepo();
  git("checkout", "-q", "-b", "paket/1-h1");
  schreibe("src/gate.js", mitZeile(0, "eins vom paket"));
  commit("paket");
  git("checkout", "-q", "master");
  schreibe("src/gate.js", mitZeile(ZEILEN.length - 1, "acht von master"));
  commit("master");
  git("checkout", "-q", "paket/1-h1");
  git("merge", "-q", "--no-edit", "master");
  const merge = git("rev-parse", "HEAD");
  assert.deepEqual(nurSrc(await eigeneDateienIn(ordner, merge)), [], "erwartet: ein sauberer Merge wird nicht als src/-Änderung geprüft");
});

test("SG-21 Merge mit -s ours verwirft eine src/-Änderung von master und zählt als src/-Änderung", async () => {
  const { ordner, git, schreibe, commit } = probeRepo();
  git("checkout", "-q", "-b", "paket/1-h1");
  schreibe("docs/x.md", ["doku vom paket"]);
  commit("paket");
  git("checkout", "-q", "master");
  schreibe("src/gate.js", mitZeile(2, "drei mit strengerem gate"));
  commit("gate");
  git("checkout", "-q", "paket/1-h1");
  git("merge", "-q", "-s", "ours", "--no-edit", "master");
  const merge = git("rev-parse", "HEAD");
  assert.deepEqual(nurSrc(await eigeneDateienIn(ordner, merge)), ["src/gate.js"], "erwartet: ein Merge, der eine src/-Änderung verwirft, ändert src/");
});

test("SG-21 von Hand gelöste Konfliktstelle unter src/ zählt als src/-Änderung", async () => {
  const { ordner, git, schreibe, commit } = probeRepo();
  git("checkout", "-q", "-b", "paket/1-h1");
  schreibe("src/gate.js", mitZeile(3, "vier vom paket"));
  commit("paket");
  git("checkout", "-q", "master");
  schreibe("src/gate.js", mitZeile(3, "vier von master"));
  commit("master");
  git("checkout", "-q", "paket/1-h1");
  assert.throws(() => git("merge", "-q", "--no-edit", "master"));
  schreibe("src/gate.js", mitZeile(3, "vier von hand"));
  const merge = commit("konflikt gelöst");
  assert.deepEqual(nurSrc(await eigeneDateienIn(ordner, merge)), ["src/gate.js"], "erwartet: eine von Hand gelöste Konfliktstelle unter src/ ändert src/");
});

test("SG-21 Verschieben aus src/ heraus und Löschen unter src/ zählen als src/-Änderung", async () => {
  const { ordner, git, commit } = probeRepo();
  mkdirSync(join(ordner, "lib"));
  git("mv", "src/weg.js", "lib/weg.js");
  const verschoben = commit("verschieben");
  assert.deepEqual(nurSrc(await eigeneDateienIn(ordner, verschoben)), ["src/weg.js"], "erwartet: Verschieben aus src/ heraus ändert src/");
  git("rm", "-q", "src/alt.js");
  const geloescht = commit("löschen");
  assert.deepEqual(nurSrc(await eigeneDateienIn(ordner, geloescht)), ["src/alt.js"], "erwartet: Löschen unter src/ ändert src/");
});

test("SG-21 ein Commit ändert src/ direkt, ein Commit nur unter docs/ ändert src/ nicht", async () => {
  const { ordner, schreibe, commit } = probeRepo();
  schreibe("src/gate.js", mitZeile(1, "zwei geändert"));
  const code = commit("code");
  assert.deepEqual(nurSrc(await eigeneDateienIn(ordner, code)), ["src/gate.js"], "erwartet: ein Commit unter src/ ändert src/");
  schreibe("docs/x.md", ["neue doku"]);
  const doku = commit("doku");
  assert.deepEqual(await eigeneDateienIn(ordner, doku), ["docs/x.md"], "erwartet: ein Commit nur unter docs/ ändert src/ nicht");
});

const REPO = "sundartha/hermes";
const PR = 7900;
const BOT = "sundartha-agent[bot]";
const KURZE_SHA_LAENGE = 7;

function octopusMitSrc() {
  const probe = probeRepo();
  const { git, schreibe, commit } = probe;
  git("checkout", "-q", "-b", "d1");
  schreibe("docs/d1.md", ["d1"]);
  commit("d1");
  git("checkout", "-q", "master");
  git("checkout", "-q", "-b", "d2");
  schreibe("docs/d2.md", ["d2"]);
  commit("d2");
  git("checkout", "-q", "master");
  const basis = git("rev-parse", "HEAD");
  git("merge", "-q", "--no-ff", "--no-commit", "d1", "d2");
  schreibe("src/boese.ts", ["boese"]);
  const merge = commit("octopus");
  assert.equal(git("rev-list", "--parents", "-n", "1", merge).split(" ").length - 1, 3, "Vorbedingung: der Merge hat drei Eltern");
  return { ...probe, basis, merge };
}

test("SG-21 Octopus-Merge mit drei Eltern, der src/boese.ts hinzufügt, zählt als src/-Änderung", async () => {
  const { ordner, merge } = octopusMitSrc();
  const dateien = await eigeneDateienIn(ordner, merge);
  assert.ok(nurSrc(dateien).length >= 1, "erwartet: ein Octopus-Merge, dessen eigene Änderung git nicht zeigt, zählt fail-closed als src/-Änderung");
});

test("SG-21 Octopus-Merge eines fremden Kontos in einem Bausystem-PR ist ein Befund", async () => {
  const { ordner, git, basis, merge } = octopusMitSrc();
  assert.ok(existsSync(WERKZEUG), "erwartet: tools/src-herkunft.mjs prüft die Herkunft von src/");
  const { srcHerkunftBefunde, echteQuellen } = await import("../../tools/src-herkunft.mjs");
  const echt = echteQuellen();
  const zweig = "paket/7900-h1";
  const pull = { number: PR, user: { login: BOT }, head: { ref: zweig, sha: merge, repo: { full_name: REPO } }, base: { ref: "master", sha: basis } };
  const pushes = [{ activity_type: "push", before: basis, after: merge, actor: { login: BOT }, timestamp: "2026-12-12T10:01:00Z" }];
  const quellen = {
    pull: async () => pull,
    commits: echt.commits,
    eigeneDateien: echt.eigeneDateien,
    pushes: async () => pushes,
    enthaelt: async (commit, after) => git("merge-base", "--is-ancestor", commit, after) === "",
  };
  const altCwd = process.cwd();
  process.chdir(ordner);
  let gefunden;
  try {
    gefunden = await srcHerkunftBefunde({ repo: REPO, pr: PR, basis, kopf: merge, quellen });
  } finally {
    process.chdir(altCwd);
  }
  assert.ok(gefunden.some((zeile) => zeile.includes(merge.slice(0, KURZE_SHA_LAENGE))), "erwartet: der fremde Octopus-Merge ist ein Befund mit kurzem SHA");
});
