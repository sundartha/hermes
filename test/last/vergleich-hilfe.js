import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";

import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { ROOT } from "../helpers.js";
import { dockerMitschrift, nachbauBisZumEnde } from "./nachbau-hilfe.js";

const LAST = join(ROOT, "test/last/vergleich-last.mjs");
const GH = join(ROOT, "test/last/gh-attrappe.mjs");
const PRODUKTION = join(ROOT, "test/last/vergleich-produktion.mjs");
const AUTOR = ["-c", "user.name=vergleich-test", "-c", "user.email=vergleich-test@last.invalid"];
const AUSFUEHRBAR = 0o755;
const DATEI_MODUS = "100644";
const HTTP_OK = 200;
const REPOSITORY = "sundartha/hermes";
const LAUF_TOKEN = "lauf-token-nur-im-test";
const OHNE_BESTAND = Object.freeze(["--bestand=ohne"]);
const GITHUB_ANTWORTET_NICHT = Object.freeze({ verhalten: "antwortet nicht" });
export const STARTET_CONTAINER = /^(run|create|start)\b/m;
export const PAKET_FEHLT = "echo 'npm error Probe: Paket fehlt' >&2; exit 1";

export function git(verzeichnis, ...argumente) {
  return execFileSync("git", ["-C", verzeichnis, ...argumente], { encoding: "utf8" }).trim();
}

export const meldet = (commit, status = HTTP_OK) => JSON.stringify({ status, text: JSON.stringify({ ok: true, commit }) });

function nochNichtGespeichert() {
  const listen = [git(ROOT, "diff", "--name-only", "-z", "HEAD"), git(ROOT, "ls-files", "--others", "--exclude-standard", "-z")];
  return listen.flatMap((liste) => liste.split("\0")).filter(Boolean);
}

export function standDesLaufs() {
  const repo = join(neuerTempOrdner(), "repo");
  git(ROOT, "clone", "--quiet", "--shared", ROOT, repo);
  for (const datei of nochNichtGespeichert()) {
    if (existsSync(join(ROOT, datei))) cpSync(join(ROOT, datei), join(repo, datei));
    else rmSync(join(repo, datei), { force: true });
  }
  git(repo, "add", "--all");
  git(repo, ...AUTOR, "commit", "--quiet", "--allow-empty", "--message", "Stand des Laufs");
  symlinkSync(join(ROOT, "node_modules"), join(repo, "node_modules"));
  return { repo, commit: git(repo, "rev-parse", "HEAD") };
}

export function weitererCommit(repo, nachricht, baum = "HEAD^{tree}") {
  return git(repo, ...AUTOR, "commit-tree", baum, "-p", "HEAD", "-m", nachricht);
}

export function commitMitStartbefehl(repo, nachricht, start) {
  const ordner = neuerTempOrdner();
  const paket = JSON.parse(git(repo, "show", "HEAD:package.json"));
  writeFileSync(join(ordner, "package.json"), JSON.stringify({ ...paket, scripts: { ...paket.scripts, start } }));
  const inhalt = git(repo, "hash-object", "-w", join(ordner, "package.json"));
  const mitIndex = (...argumente) => execFileSync("git", ["-C", repo, ...argumente], { encoding: "utf8", env: { ...process.env, GIT_INDEX_FILE: join(ordner, "index") } }).trim();
  mitIndex("read-tree", "HEAD");
  mitIndex("update-index", "--cacheinfo", `${DATEI_MODUS},${inhalt},package.json`);
  return weitererCommit(repo, nachricht, mitIndex("write-tree"));
}

function befehlImPfad(name, skript, pfad) {
  const ordner = neuerTempOrdner();
  writeFileSync(join(ordner, name), `#!/bin/sh\n${skript}\n`, { mode: AUSFUEHRBAR });
  return `${ordner}${delimiter}${pfad}`;
}

export function npmOhneInstallation(pfad) {
  return befehlImPfad("npm", "exit 0", pfad);
}

export function npmMitPaketenDesLaufs(pfad) {
  const pakete = join(ROOT, "node_modules");
  const ohneCacheAndererTests = `'${pakete}/'[!.]* '${pakete}/.bin' '${pakete}/.package-lock.json'`;
  const skript = `if [ "$1" != ci ]; then
  echo "npm-Ersatz: erwartet ist npm ci, aufgerufen wurde npm $*" >&2
  exit 1
fi
if ! cmp package-lock.json '${join(ROOT, "package-lock.json")}' >&2; then
  echo "npm-Ersatz: der Stand braucht andere Pakete, als im Lauf installiert sind" >&2
  exit 1
fi
mkdir node_modules
exec cp -a ${ohneCacheAndererTests} node_modules`;
  return befehlImPfad("npm", skript, pfad);
}

export function installierePaketeDesLaufs(verzeichnis) {
  execFileSync("npm", ["ci"], { cwd: verzeichnis, env: { ...process.env, PATH: npmMitPaketenDesLaufs(process.env.PATH) } });
}

export function npmAufBeidenSeiten({ pfad, commit, tut }) {
  const mitschrift = join(neuerTempOrdner(), "staende");
  const skript = `stand=$(git rev-parse HEAD)
sleep 600 &
schlaf=$!
trap 'kill "$schlaf" 2>/dev/null; wait "$schlaf"' EXIT
beende() {
  kill "$schlaf" 2>/dev/null
  sleep 1
  mkdir -p "$PWD/node_modules" && echo spaet > "$PWD/node_modules/spaet"
  exit 1
}
trap beende TERM
echo "$stand" >> '${mitschrift}'
until [ "$(wc -l < '${mitschrift}')" -ge 2 ]; do sleep 0.1; done
if [ "$stand" = '${commit}' ]; then
  ${tut}
fi
wait "$schlaf"`;
  return {
    pfad: befehlImPfad("npm", skript, pfad),
    installiert: () => (existsSync(mitschrift) ? readFileSync(mitschrift, "utf8").split("\n").filter(Boolean).sort() : []),
  };
}

function gelesen(datei) {
  return existsSync(datei) ? readFileSync(datei, "utf8") : "";
}

const zeilenAus = (datei) => gelesen(datei).split("\n").filter(Boolean).map((zeile) => JSON.parse(zeile));

function ghImPfad(github, pfad) {
  const [auftrag, mitschrift] = ["auftrag.json", "mitschrift"].map((name) => join(neuerTempOrdner(), name));
  writeFileSync(auftrag, JSON.stringify({ ...github, mitschrift, token: LAUF_TOKEN }));
  const eintraege = (was) => zeilenAus(mitschrift).filter((eintrag) => eintrag.was === was);
  return {
    pfad: befehlImPfad("gh", `exec '${process.execPath}' '${GH}' '${auftrag}' "$@"`, pfad),
    aufrufe: () => eintraege("aufruf").map(({ argumente }) => argumente.join(" ")),
    geladen: () => eintraege("geladen").map(({ lauf, name }) => ({ lauf, name })),
  };
}

export function stelleGh(t, github) {
  const gesetzt = { PATH: ghImPfad(github, process.env.PATH).pfad, GH_TOKEN: LAUF_TOKEN };
  const vorher = Object.fromEntries(Object.keys(gesetzt).map((name) => [name, process.env[name]]));
  Object.assign(process.env, gesetzt);
  t.after(() => {
    for (const [name, wert] of Object.entries(vorher)) {
      if (wert === undefined) delete process.env[name];
      else process.env[name] = wert;
    }
  });
}

export async function vergleiche(t, { repo, staende = [], vorgaben = OHNE_BESTAND, produktion = "antwortet nicht", github = GITHUB_ANTWORTET_NICHT, pfad = process.env.PATH, last = {}, davor }) {
  const gh = ghImPfad(github, pfad);
  const ordner = neuerTempOrdner();
  const arbeitsordner = neuerTempOrdner();
  const ergebnisse = join(ordner, "ergebnisse");
  const [zusammenfassung, anfragen, protokoll] = ["zusammenfassung.md", "anfragen", "protokoll"].map((name) => join(ordner, name));
  for (const datei of [zusammenfassung, anfragen, protokoll]) writeFileSync(datei, "");
  const lauf = await nachbauBisZumEnde(t, [...vorgaben, ...staende, "--ergebnisse", ergebnisse, "--", process.execPath, LAST, protokoll, JSON.stringify(last)], {
    pfad: gh.pfad,
    davor,
    programm: join(repo, "scripts/last/vergleich.mjs"),
    vorspann: ["--import", PRODUKTION],
    umgebung: { TMPDIR: arbeitsordner, GITHUB_STEP_SUMMARY: zusammenfassung, GITHUB_REPOSITORY: REPOSITORY, GH_TOKEN: LAUF_TOKEN, TEST_PRODUKTION: produktion, TEST_PRODUKTION_ANFRAGEN: anfragen, npm_config_offline: "true" },
    cwd: repo,
  });
  return {
    ...lauf,
    zusammenfassung: gelesen(zusammenfassung),
    fragtProduktion: gelesen(anfragen).split("\n").filter(Boolean),
    fragtGithub: gh.aufrufe(),
    geladen: gh.geladen(),
    protokoll: zeilenAus(protokoll),
    dateien: existsSync(ergebnisse) ? readdirSync(ergebnisse).sort() : [],
    lies: (name) => gelesen(join(ergebnisse, name)),
    uebrigeOrdner: readdirSync(arbeitsordner),
  };
}

export function pruefeAufgeraeumt(lauf, docker) {
  assert.deepEqual(lauf.uebrigeProzesse, [], "kein Prozess des Vergleichs läuft weiter");
  assert.deepEqual(lauf.uebrigeOrdner, [], "kein ausgecheckter Stand bleibt auf der Platte");
  if (docker) assert.deepEqual(docker.uebrig(), [], "es gibt keinen Container des Vergleichs mehr, auch keinen gestoppten");
}

export async function pruefeEndeVorDemAufbau(t, { repo, commit, nennt, nenntNicht, ...angaben }) {
  const docker = dockerMitschrift();
  const npm = npmAufBeidenSeiten({ pfad: docker.pfad, commit, tut: PAKET_FEHLT });
  const lauf = await vergleiche(t, { repo, pfad: npm.pfad, ...angaben });
  assert.notEqual(lauf.status, 0, lauf.ausgabe);
  for (const [ort, text] of Object.entries({ Zusammenfassung: lauf.zusammenfassung, Protokoll: lauf.ausgabe })) {
    assert.ok(text.split("\n").some((zeile) => nennt.every((muster) => muster.test(zeile))), `${ort} nennt in einem Satz ${nennt.join(" und ")}:\n${text}`);
    if (nenntNicht) assert.doesNotMatch(text, nenntNicht, `${ort} nennt keinen falschen Grund`);
  }
  assert.deepEqual(npm.installiert(), [], "nichts wird installiert");
  assert.doesNotMatch(docker.aufrufe(), STARTET_CONTAINER, "Docker startet keinen Container");
  pruefeAufgeraeumt(lauf);
  return lauf;
}

export function pruefeGrundBeiSeite(lauf, { seite, andere, grund }) {
  assert.notEqual(lauf.status, 0, `ein gescheiterter Vergleich ist kein Erfolg:\n${lauf.ausgabe}`);
  const [nenntSeite, nenntAndere] = [seite, andere].map((name) => new RegExp(`\\b${name}`, "i"));
  for (const [ort, text] of Object.entries({ Zusammenfassung: lauf.zusammenfassung, Protokoll: lauf.ausgabe })) {
    const passt = (zeile) => nenntSeite.test(zeile) && grund.test(zeile) && !nenntAndere.test(zeile);
    assert.ok(text.split("\n").some(passt), `${ort} nennt in einem Satz die Seite ${seite}, nicht die Seite ${andere}, und den Grund ${grund}:\n${text}`);
  }
  assert.doesNotMatch(lauf.zusammenfassung, /\| Urteil \|/, "ein gescheiterter Vergleich zeigt keine Tabelle mit Urteilen");
}
