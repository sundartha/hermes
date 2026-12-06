import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { befundeFuerLauf } from "../../tools/freigabe.mjs";
import * as pruefen from "../../tools/pruefen.mjs";

const PRUEFEN = fileURLToPath(new URL("../../tools/pruefen.mjs", import.meta.url));
const DATEI = "tools/basis/selbstpruefung.json";

function repo(inhalt) {
  const ordner = mkdtempSync(join(tmpdir(), "uhr-bestand-"));
  const git = (...argv) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...argv], { cwd: ordner, encoding: "utf8" });
  git("init", "-q");
  mkdirSync(join(ordner, "tools/basis"), { recursive: true });
  if (inhalt !== undefined) writeFileSync(join(ordner, DATEI), JSON.stringify(inhalt));
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "basis");
  return { ordner, basis: git("rev-parse", "HEAD").trim() };
}

function bestaende({ ordner, basis }, jetzt) {
  writeFileSync(join(ordner, DATEI), JSON.stringify(jetzt));
  const lauf = spawnSync("node", [PRUEFEN, "bestaende", "--basis", basis], { cwd: ordner, encoding: "utf8", env: { ...process.env, GITHUB_ACTIONS: "true" } });
  return { rot: lauf.status !== 0, ausgabe: lauf.stdout };
}

test("selbstpruefung.json wird je Feld geführt: befunde und die drei Uhr-Listen", () => {
  const felder = pruefen.BESTAENDE.filter((bestand) => bestand.datei === DATEI && bestand.feld !== undefined).map((bestand) => bestand.feld);
  assert.deepEqual(felder, ["befunde", "uhrBestand", "uhrQuellenBestand", "uhrTestsBestand"]);
});

test("feldFehlt: wahr nur, wenn die Datei auf der Basis das Feld nicht hat", () => {
  const mit = repo({ befunde: [], uhrBestand: [] });
  const ohne = repo({ befunde: [] });
  const keineDatei = repo();
  try {
    const cwd = process.cwd();
    const tabelle = [
      [mit, { datei: DATEI, feld: "uhrBestand" }, false],
      [ohne, { datei: DATEI, feld: "uhrBestand" }, true],
      [ohne, { datei: DATEI, feld: "befunde" }, false],
      [ohne, { datei: DATEI }, false],
      [keineDatei, { datei: DATEI, feld: "uhrBestand" }, false],
    ];
    for (const [stand, bestand, erwartet] of tabelle) {
      process.chdir(stand.ordner);
      assert.equal(pruefen.feldFehlt(stand.basis, bestand), erwartet, JSON.stringify(bestand));
    }
    process.chdir(cwd);
  } finally {
    for (const stand of [mit, ohne, keineDatei]) rmSync(stand.ordner, { recursive: true, force: true });
  }
});

test("bestaende: ein Feld, das auf der Basis fehlt, zählt nicht als neu", () => {
  const stand = repo({ befunde: ["a"] });
  try {
    const lauf = bestaende(stand, { befunde: ["a"], uhrBestand: ["x"], uhrQuellenBestand: ["y"], uhrTestsBestand: ["z"] });
    assert.equal(lauf.rot, false, lauf.ausgabe);
  } finally {
    rmSync(stand.ordner, { recursive: true, force: true });
  }
});

test("bestaende: ein neuer Eintrag in einem Feld, das auf der Basis steht, ist rot; ein gestrichener ist grün", () => {
  const stand = repo({ befunde: ["a"], uhrBestand: ["x", "y"] });
  try {
    const rot = bestaende(stand, { befunde: ["a"], uhrBestand: ["x", "y", "neu"] });
    assert.equal(rot.rot, true);
    assert.match(rot.ausgabe, /selbstpruefung\.json: neu oder öfter eingefroren: .*neu/);
    assert.equal(bestaende(stand, { befunde: ["a"], uhrBestand: ["x"] }).rot, false);
  } finally {
    rmSync(stand.ordner, { recursive: true, force: true });
  }
});

test("Freigabe-Schranke: ein neues Uhr-Feld in selbstpruefung.json auf einem paket-Branch ist ein Befund", () => {
  const stand = repo({ befunde: ["a"] });
  const cwd = process.cwd();
  try {
    writeFileSync(join(stand.ordner, DATEI), JSON.stringify({ befunde: ["a"], uhrBestand: ["test/x.test.js"] }));
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-am", "kopf"], { cwd: stand.ordner });
    const kopf = execFileSync("git", ["rev-parse", "HEAD"], { cwd: stand.ordner, encoding: "utf8" }).trim();
    process.chdir(stand.ordner);
    const pull = { number: 1, head: { sha: kopf, ref: "paket/x" }, user: { login: "sundartha-agent[bot]" } };
    const reviews = [{ user: { login: "sundartha-pruefer[bot]" }, state: "APPROVED", commit_id: kopf }];
    const befunde = befundeFuerLauf({ pull, reviews, dateien: [{ pfad: DATEI, status: "M" }], imQueue: false, basis: stand.basis, kopf, ziel: kopf });
    assert.equal(befunde.length, 0, `erwartet: nach unabhängiger Prüfung kein Befund der Freigabe auf paket/*, bekommen: ${JSON.stringify(befunde)}`);
    assert.doesNotMatch(befunde.join("\n"), /Prüfregel auf Branch/);
  } finally {
    process.chdir(cwd);
    rmSync(stand.ordner, { recursive: true, force: true });
  }
});
