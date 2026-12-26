import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

const PROZESS_ZU_ENDE = new Set(["ENOENT", "ESRCH"]);
const ERLAUBTE_KERNE = /^Cpus_allowed_list:\s*(\S+)$/m;
const LAUSCHENDER_PROZESS = /\bpid=(\d+)/;

function kerneAus(liste) {
  return liste.split(",").flatMap((bereich) => {
    const [erster, letzter = erster] = bereich.split("-").map(Number);
    return Array.from({ length: letzter - erster + 1 }, (_, stelle) => erster + stelle);
  });
}

function solangeErLaeuft(lies) {
  try {
    return lies();
  } catch (fehler) {
    if (PROZESS_ZU_ENDE.has(fehler.code)) return [];
    throw fehler;
  }
}

function kerneDerThreads(prozess) {
  const vorhanden = new Set(kerneAus(readFileSync("/sys/devices/system/cpu/online", "utf8").trim()));
  const threads = solangeErLaeuft(() => readdirSync(`/proc/${prozess}/task`));
  return threads.flatMap((thread) =>
    solangeErLaeuft(() => {
      const [, liste] = ERLAUBTE_KERNE.exec(readFileSync(`/proc/${prozess}/task/${thread}/status`, "utf8"));
      return [kerneAus(liste).filter((kern) => vorhanden.has(kern)).join(",")];
    }),
  );
}

function prozesseIn(container) {
  return spawnSync("docker", ["top", container, "-eo", "pid"], { encoding: "utf8" }).stdout.match(/\d+/g) ?? [];
}

function prozessAnPort(adresse) {
  const { stdout } = spawnSync("ss", ["--no-header", "--listening", "--tcp", "--numeric", "--processes", `sport = :${new URL(adresse).port}`], { encoding: "utf8" });
  return LAUSCHENDER_PROZESS.exec(stdout)?.slice(1) ?? [];
}

export function kerneJeTeil({ hermes, postgres, ersatz }) {
  const prozesse = { Hermes: prozesseIn(hermes), Postgres: prozesseIn(postgres), "Ersatz-Server": prozessAnPort(ersatz), Lasttreiber: [process.pid] };
  return Object.fromEntries(Object.entries(prozesse).map(([teil, kennungen]) => [teil, [...new Set(kennungen.flatMap(kerneDerThreads))]]));
}
