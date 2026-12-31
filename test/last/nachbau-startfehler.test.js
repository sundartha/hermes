import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { ROOT } from "../helpers.js";
import { dockerMitschrift, echtesDockerMitEingriff, nachbauBisZumEnde, ohneDocker } from "./nachbau-hilfe.js";

const ZEITGRENZE_MS = 150_000;
const NUR_IM_STAGING_LASTLAUF = ["aufraeumen", "ausfall", "grenzen", "skalieren", "stress"];
const ERSATZ_SERVER = "scripts/ersatz/server.mjs";
const TEILE = ["Hermes", "Postgres", "Ersatz-Server"];
const STARTET_CONTAINER = /^(run|create|start)\b/m;

const git = (verzeichnis, ...argumente) => execFileSync("git", ["-C", verzeichnis, ...argumente], { encoding: "utf8" });

function argumenteFuer({ verzeichnis = ROOT, art = "vergleich" } = {}) {
  return ["--verzeichnis", verzeichnis, "--art", art, "--ergebnis", join(neuerTempOrdner(), "ergebnis.json")];
}

function standOhneAbhaengigkeiten() {
  const verzeichnis = join(neuerTempOrdner(), "stand");
  git(ROOT, "clone", "--quiet", "--shared", ROOT, verzeichnis);
  return verzeichnis;
}

function programmKopieMitErsatzServer(inhalt) {
  const kopie = realpathSync(neuerTempOrdner());
  const dateien = git(ROOT, "ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0").filter((datei) => datei && existsSync(join(ROOT, datei)));
  for (const datei of dateien) cpSync(join(ROOT, datei), join(kopie, datei));
  symlinkSync(join(ROOT, "node_modules"), join(kopie, "node_modules"));
  writeFileSync(join(kopie, ERSATZ_SERVER), inhalt);
  return join(kopie, "scripts/last/nachbau.mjs");
}

function pruefeMeldung(lauf, docker, { teil, zeilen }) {
  assert.notEqual(lauf.status, 0, `ein gescheiterter Start ist kein Erfolg:\n${lauf.ausgabe}`);
  const genannt = TEILE.filter((name) => new RegExp(`\\b${name}\\b`).test(lauf.ausgabe));
  assert.deepEqual(genannt, [teil], `die Meldung nennt genau den Teil, der nicht startet:\n${lauf.ausgabe}`);
  for (const zeile of zeilen) assert.ok(lauf.ausgabe.includes(zeile), `die Meldung zeigt den Grund „${zeile}“:\n${lauf.ausgabe}`);
  assert.deepEqual(lauf.uebrigeProzesse, [], "kein Prozess des Aufbaus läuft weiter");
  assert.deepEqual(docker.uebrig(), [], "es gibt keinen Container des Aufbaus mehr, auch keinen gestoppten");
}

function pruefeAbsturzVorDerFristErkannt({ ausgabe }, teil) {
  assert.ok(ausgabe.includes(`${teil} ist beim Start ausgefallen`), `die Meldung nennt den Absturz von ${teil}:\n${ausgabe}`);
  assert.doesNotMatch(ausgabe, /nicht bereit/, "das Programm wartet nicht, bis die Startfrist abläuft");
}

test("Nachbau: stürzt Hermes beim Start ab, meldet das Programm das vor Ablauf der Startfrist mit den letzten Protokollzeilen von Hermes", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const docker = echtesDockerMitEingriff(t);
  const lauf = await nachbauBisZumEnde(t, argumenteFuer({ verzeichnis: standOhneAbhaengigkeiten() }), docker);
  pruefeAbsturzVorDerFristErkannt(lauf, "Hermes");
  pruefeMeldung(lauf, docker, { teil: "Hermes", zeilen: ["ERR_MODULE_NOT_FOUND"] });
});

test("Nachbau: stürzt Postgres beim Start ab, meldet das Programm das vor Ablauf der Startfrist mit den letzten Protokollzeilen von Postgres", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const docker = echtesDockerMitEingriff(t, (echtes) => `"run "*" postgres:"*) exec '${echtes}' "$@" -c kein_parameter=1 ;;`);
  const lauf = await nachbauBisZumEnde(t, argumenteFuer(), docker);
  pruefeAbsturzVorDerFristErkannt(lauf, "Postgres");
  pruefeMeldung(lauf, docker, { teil: "Postgres", zeilen: ["kein_parameter"] });
});

test("Nachbau: lässt sich das Image von Postgres nicht laden, nennt die Meldung Postgres und den Grund von Docker", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const docker = echtesDockerMitEingriff(t, () => `*" postgres:"*) echo "manifest unknown" >&2; exit 1 ;;`);
  const lauf = await nachbauBisZumEnde(t, argumenteFuer(), docker);
  pruefeMeldung(lauf, docker, { teil: "Postgres", zeilen: ["manifest unknown"] });
});

const KAPUTTE_ERSATZ_SERVER = [
  { fall: "endet beim Start", inhalt: 'console.log("Probe: letzte Ausgabe");\nconsole.error("Probe: Fehlergrund");\nprocess.exitCode = 1;\n', zeilen: ["Probe: letzte Ausgabe", "Probe: Fehlergrund"] },
  { fall: "wird nie bereit", inhalt: 'console.log("Probe: letzte Ausgabe");\nsetInterval(() => {}, 1000);\n', zeilen: ["Probe: letzte Ausgabe"] },
];

for (const { fall, inhalt, zeilen } of KAPUTTE_ERSATZ_SERVER) {
  test(`Nachbau: der Ersatz-Server ${fall}, die Meldung nennt ihn mit seinen letzten Protokollzeilen`, { timeout: ZEITGRENZE_MS }, async (t) => {
    if (ohneDocker(t)) return;
    const docker = echtesDockerMitEingriff(t);
    const lauf = await nachbauBisZumEnde(t, argumenteFuer(), { pfad: docker.pfad, programm: programmKopieMitErsatzServer(inhalt) });
    pruefeMeldung(lauf, docker, { teil: "Ersatz-Server", zeilen });
  });
}

function ordnerOhneGit() {
  const verzeichnis = join(neuerTempOrdner(), "ohne-git");
  mkdirSync(verzeichnis);
  cpSync(join(ROOT, ".nvmrc"), join(verzeichnis, ".nvmrc"));
  return verzeichnis;
}

function standOhneNvmrc() {
  const verzeichnis = standOhneAbhaengigkeiten();
  rmSync(join(verzeichnis, ".nvmrc"));
  return verzeichnis;
}

const UNBRAUCHBARE_VERZEICHNISSE = [
  { fehlt: "ein Git-Stand", verzeichnis: ordnerOhneGit, grund: /\bGit\b/ },
  { fehlt: ".nvmrc", verzeichnis: standOhneNvmrc, grund: /\.nvmrc/ },
];

for (const { fehlt, verzeichnis, grund } of UNBRAUCHBARE_VERZEICHNISSE) {
  test(`Nachbau: fehlt im Verzeichnis ${fehlt}, nennt das Programm Grund und Verzeichnis, bevor ein Container startet`, { timeout: ZEITGRENZE_MS }, async (t) => {
    if (ohneDocker(t)) return;
    const { pfad, aufrufe } = dockerMitschrift();
    const stand = verzeichnis();
    const lauf = await nachbauBisZumEnde(t, argumenteFuer({ verzeichnis: stand }), { pfad });
    assert.notEqual(lauf.status, 0);
    assert.match(lauf.ausgabe, grund);
    assert.ok(lauf.ausgabe.includes(stand), `die Meldung nennt das Verzeichnis:\n${lauf.ausgabe}`);
    assert.doesNotMatch(aufrufe(), STARTET_CONTAINER, "Docker startet keinen Container");
  });
}

test("Nachbau: fehlt Docker, nennt das Programm Docker als Grund", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const nurGit = neuerTempOrdner();
  symlinkSync(execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim(), join(nurGit, "git"));
  const lauf = await nachbauBisZumEnde(t, argumenteFuer(), { pfad: nurGit });
  assert.notEqual(lauf.status, 0);
  assert.match(lauf.ausgabe, /\bDocker\b/);
});

for (const art of NUR_IM_STAGING_LASTLAUF) {
  test(`Nachbau: die Art ${art} kann er nicht fahren und lehnt sie mit Namen ab, bevor ein Container startet`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const { pfad, aufrufe } = dockerMitschrift();
    const lauf = await nachbauBisZumEnde(t, argumenteFuer({ art }), { pfad });
    assert.notEqual(lauf.status, 0);
    assert.match(lauf.ausgabe, new RegExp(`\\b${art}\\b`), "die Meldung nennt die abgelehnte Art");
    assert.doesNotMatch(aufrufe(), STARTET_CONTAINER, "Docker startet keinen Container");
  });
}
