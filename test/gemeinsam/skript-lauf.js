import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";

import { letzteZeilen, warteAuf } from "./instanz-ausgabe.js";

const PROZESSLISTE = ["-A", "-o", "pid=,ppid="];
const KEIN_PROZESS = "ESRCH";

function mitNachkommen(wurzel) {
  const liste = spawnSync("ps", PROZESSLISTE, { encoding: "utf8" });
  if (liste.error) throw liste.error;
  const zeilen = liste.stdout.trim().split("\n");
  const prozesse = zeilen.map((zeile) => zeile.trim().split(/\s+/).map(Number));
  const baum = [wurzel];
  for (const eltern of baum) baum.push(...prozesse.filter(([, ppid]) => ppid === eltern).map(([pid]) => pid));
  return baum;
}

function beende(pid) {
  try {
    process.kill(pid, "SIGTERM");
  } catch (fehler) {
    if (fehler.code !== KEIN_PROZESS) throw fehler;
  }
}

export function skriptLauf(name, [befehl, ...argumente], { cwd, env } = {}) {
  let gesamt = "";
  const wartestelle = () => [`Ende von ${name}, ${gesamt ? "bisherige Ausgabe:" : "bisher ohne Ausgabe"}`, ...(gesamt ? letzteZeilen(gesamt) : [])].join("\n");
  return warteAuf(wartestelle, async (abbruch) => {
    const kind = spawn(befehl, argumente, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const ausgabe = { stdout: "", stderr: "" };
    for (const strom of ["stdout", "stderr"]) {
      kind[strom].setEncoding("utf8").on("data", (teil) => {
        ausgabe[strom] += teil;
        gesamt += teil;
      });
    }
    const beenden = () => {
      if (kind.exitCode === null && kind.signalCode === null) mitNachkommen(kind.pid).forEach(beende);
      kind.stdout.destroy();
      kind.stderr.destroy();
    };
    abbruch.addEventListener("abort", beenden, { once: true });
    const [status, signal] = await once(kind, "close");
    abbruch.removeEventListener("abort", beenden);
    abbruch.throwIfAborted();
    if (signal) throw new Error(`${name} endete durch ${signal}, bisherige Ausgabe:\n${gesamt}`);
    return { status, ...ausgabe, ausgabe: gesamt };
  });
}
