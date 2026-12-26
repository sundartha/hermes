import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { ROOT } from "../helpers.js";

const PROGRAMM = join(ROOT, "scripts/last/nachbau.mjs");
const BEOBACHTER = join(ROOT, "test/last/nachbau-beobachter.mjs");
const OHNE_DOCKER = "kein Docker unter Linux, den Nachbau prüft die CI";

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
