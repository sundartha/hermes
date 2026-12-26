import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { delimiter, join } from "node:path";

import { letzteZeilen, warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { ROOT } from "../helpers.js";

const PROGRAMM = join(ROOT, "scripts/last/nachbau.mjs");
const BEOBACHTER = join(ROOT, "test/last/nachbau-beobachter.mjs");
const OHNE_DOCKER = "kein Docker unter Linux, den Nachbau prüft die CI";
const AUSFUEHRBAR = 0o755;
const KEIN_PROZESS = "ESRCH";
const SIGNAL_EXIT_AB = 128;

export function docker(...argumente) {
  return spawnSync("docker", argumente, { encoding: "utf8" });
}

export function ohneDocker(t) {
  if (process.platform === "linux" && docker("version").status === 0) return false;
  assert.ok(!process.env.CI, "in der CI muss Docker laufen, sonst bliebe der Nachbau ungeprüft");
  t.skip(OHNE_DOCKER);
  return true;
}

export function starteNachbau(argumente, umgebung = {}) {
  return skriptLauf("Nachbau", [process.execPath, PROGRAMM, ...argumente], { cwd: ROOT, env: kindUmgebung(umgebung) });
}

function containerNoch({ id }) {
  return docker("ps", "--all", "--quiet", "--no-trunc", "--filter", `id=${id}`).stdout.trim() !== "";
}

export function uebrigeContainer({ container }) {
  return Object.keys(container).filter((teil) => containerNoch(container[teil]));
}

function raeumeAuf(datei) {
  if (!existsSync(datei)) return;
  const { container } = JSON.parse(readFileSync(datei, "utf8"));
  docker("rm", "--force", "--volumes", ...Object.values(container).map(({ id }) => id));
}

export async function messeMitBeobachter(t, { verzeichnis, last, umgebung }) {
  const ordner = neuerTempOrdner();
  const ergebnisDatei = join(ordner, "ergebnis.json");
  const beobachtungsDatei = join(ordner, "beobachtung.json");
  t.after(() => raeumeAuf(beobachtungsDatei));
  const k6Befehl = [process.execPath, BEOBACHTER, beobachtungsDatei, last];
  const lauf = await starteNachbau(["--verzeichnis", verzeichnis, "--art", "vergleich", "--ergebnis", ergebnisDatei, "--", ...k6Befehl], umgebung);
  assert.ok(existsSync(beobachtungsDatei), `der Nachbau startet Hermes und danach die Last, endete aber vorher mit ${lauf.status}:\n${lauf.ausgabe}`);
  return { lauf, ergebnisDatei, beobachtung: JSON.parse(readFileSync(beobachtungsDatei, "utf8")) };
}

function schreibeDockerBefehl(skript) {
  const ordner = neuerTempOrdner();
  writeFileSync(join(ordner, "docker"), `#!/bin/sh\n${skript}\n`, { mode: AUSFUEHRBAR });
  return `${ordner}${delimiter}${process.env.PATH}`;
}

function gelesen(datei) {
  return existsSync(datei) ? readFileSync(datei, "utf8") : "";
}

export function dockerMitschrift() {
  const mitschrift = join(neuerTempOrdner(), "aufrufe");
  return { pfad: schreibeDockerBefehl(`echo "$@" >> '${mitschrift}'`), aufrufe: () => gelesen(mitschrift) };
}

export function echtesDockerMitEingriff(t, zweigImCase = () => "") {
  const echtes = spawnSync("sh", ["-c", "command -v docker"], { encoding: "utf8" }).stdout.trim();
  const namensDatei = join(neuerTempOrdner(), "namen");
  const pfad = schreibeDockerBefehl(`if [ "$1" = run ]; then
  davor=
  for wort in "$@"; do
    if [ "$davor" = --name ]; then echo "$wort" >> '${namensDatei}'; fi
    davor=$wort
  done
fi
case "$*" in
${zweigImCase(echtes)}
*) ;;
esac
exec '${echtes}' "$@"`);
  const namen = () => gelesen(namensDatei).split("\n").filter(Boolean);
  const vorhanden = () => docker("ps", "--all", "--format", "{{.Names}}").stdout.split("\n");
  t.after(() => namen().length > 0 && docker("rm", "--force", "--volumes", ...namen()));
  return {
    pfad,
    gestartet: namen,
    uebrig: () => namen().filter((name) => vorhanden().includes(name)),
  };
}

function beendeGruppe(gruppe) {
  try {
    process.kill(-gruppe, "SIGTERM");
  } catch (fehler) {
    if (fehler.code !== KEIN_PROZESS) throw fehler;
  }
}

function prozesseDer(gruppe) {
  const zeilen = spawnSync("ps", ["-A", "-o", "pgid=,args="], { encoding: "utf8" }).stdout.split("\n");
  return zeilen.map((zeile) => zeile.trim()).filter((zeile) => zeile.startsWith(`${gruppe} `));
}

export async function nachbauBisZumEnde(t, argumente, { pfad = process.env.PATH, programm = PROGRAMM, davor = [], vorspann = [], umgebung = {}, cwd = ROOT } = {}) {
  const ausgabeDatei = join(neuerTempOrdner(), "ausgabe");
  const ziel = openSync(ausgabeDatei, "w");
  const [befehl, ...rest] = [...davor, process.execPath, ...vorspann, programm, ...argumente];
  const kind = spawn(befehl, rest, { cwd, env: kindUmgebung({ ...umgebung, PATH: pfad }), stdio: ["ignore", ziel, ziel], detached: true });
  closeSync(ziel);
  t.after(() => beendeGruppe(kind.pid));
  const wartestelle = () => ["Ende von Nachbau, bisherige Ausgabe:", ...letzteZeilen(gelesen(ausgabeDatei))].join("\n");
  return warteAuf(wartestelle, async (abbruch) => {
    const [code, signal] = await once(kind, "exit", { signal: abbruch });
    return { status: code ?? SIGNAL_EXIT_AB + constants.signals[signal], ausgabe: gelesen(ausgabeDatei), uebrigeProzesse: prozesseDer(kind.pid) };
  });
}

export function mitBeobachter(last, schalter = []) {
  const ordner = neuerTempOrdner();
  const ergebnisDatei = join(ordner, "ergebnis.json");
  const beobachtungsDatei = join(ordner, "beobachtung.json");
  const k6Befehl = [process.execPath, BEOBACHTER, beobachtungsDatei, last];
  return {
    ergebnisDatei,
    k6Befehl,
    argumente: ["--verzeichnis", ROOT, "--art", "vergleich", "--ergebnis", ergebnisDatei, ...schalter, "--", ...k6Befehl],
    beobachtung: (lauf) => {
      assert.ok(existsSync(beobachtungsDatei), `der Nachbau startet Hermes und danach die Last, endete aber vorher mit ${lauf.status}:\n${lauf.ausgabe}`);
      return JSON.parse(readFileSync(beobachtungsDatei, "utf8"));
    },
  };
}
