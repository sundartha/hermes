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
