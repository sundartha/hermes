import { spawn } from "node:child_process";
import { once } from "node:events";

const ALS_EIGENE_PROZESSGRUPPE = { detached: true };
const PROZESS_SCHON_BEENDET = "ESRCH";
const ABBRUCH_NACHFRIST_MS = 10_000;

function laeuftNoch(kind) {
  return kind.exitCode === null && kind.signalCode === null;
}

function signalisiere(kind, signal) {
  if (!laeuftNoch(kind)) return;
  try {
    process.kill(-kind.pid, signal);
  } catch (fehler) {
    if (fehler.code !== PROZESS_SCHON_BEENDET) throw fehler;
  }
}

export function neueLaeufe() {
  return { aktiv: new Set(), abbruch: new AbortController() };
}

function nie() {
  return new Promise(() => {});
}

function beendeLauf(kind) {
  signalisiere(kind, "SIGTERM");
  setTimeout(() => signalisiere(kind, "SIGKILL"), ABBRUCH_NACHFRIST_MS).unref();
}

export function starteLauf(argumente, { fristMs, ...optionen }, laeufe) {
  if (laeufe.abbruch.signal.aborted) return nie();
  const kind = spawn(process.execPath, argumente, { ...optionen, ...ALS_EIGENE_PROZESSGRUPPE });
  laeufe.aktiv.add(kind);
  const uhr = fristMs === undefined ? null : setTimeout(() => beendeLauf(kind), fristMs);
  return new Promise((fertig) =>
    kind.on("exit", (code) => {
      if (uhr !== null) clearTimeout(uhr);
      laeufe.aktiv.delete(kind);
      if (!laeufe.abbruch.signal.aborted) fertig(code === 0);
    }),
  );
}

export function beendeRestlaeufe(laeufe) {
  for (const kind of laeufe.aktiv) beendeLauf(kind);
}

export async function brichLaeufeAb(laeufe) {
  laeufe.abbruch.abort();
  const beendet = [...laeufe.aktiv].map((kind) => once(kind, "exit"));
  beendeRestlaeufe(laeufe);
  await Promise.all(beendet);
}
