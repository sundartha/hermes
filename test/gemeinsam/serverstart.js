import { EventEmitter, once } from "node:events";

import { laufendeAusgaben, merkeVonSelbstBeendet, warteAuf } from "./instanz-ausgabe.js";

const STARTZEILE = /laeuft auf http:\/\/localhost:(\d+)/;

const laeuftNoch = (kind) => kind.exitCode === null && kind.signalCode === null;

export function ausgabeSammeln(kind) {
  const ausgabe = { text: "" };
  const ereignisse = new EventEmitter();
  const anhaengen = (teil) => {
    ausgabe.text += teil.toString();
    ereignisse.emit("aenderung", "log");
  };
  kind.stdout.on("data", anhaengen);
  kind.stderr.on("data", anhaengen);
  laufendeAusgaben.add(ausgabe);
  kind.once("exit", () => laufendeAusgaben.delete(ausgabe));
  return { ausgabe, ereignisse };
}

export function portAusStartzeile({ ausgabe, ereignisse }) {
  return new Promise((fertig) => {
    const pruefen = () => {
      const treffer = STARTZEILE.exec(ausgabe.text);
      if (!treffer) return;
      ereignisse.off("aenderung", pruefen);
      fertig(Number(treffer[1]));
    };
    ereignisse.on("aenderung", pruefen);
    pruefen();
  });
}

function eigenesEndeMerken(kind, ausgabe) {
  kind.once("exit", (code, signal) => {
    if (!kind.killed) merkeVonSelbstBeendet(ausgabe, signal ? `Signal ${signal}` : `code ${code}`);
  });
}

export async function kindBeenden(kind) {
  if (!laeuftNoch(kind)) return;
  const beendet = once(kind, "exit");
  kind.kill("SIGTERM");
  await beendet;
}

export async function bereitOderBeendet(kind, bereit) {
  const arbeit = (abbruch) =>
    new Promise((fertig, gescheitert) => {
      abbruch.addEventListener("abort", () => gescheitert(abbruch.reason), { once: true });
      kind.once("close", (code) => fertig({ code }));
      bereit.then((wert) => fertig({ bereit: wert }), gescheitert);
    });
  try {
    return await warteAuf(() => "Serverstart", arbeit);
  } catch (fehler) {
    await kindBeenden(kind);
    throw fehler;
  }
}

export async function startAbwarten(kind, { ausgabe, ereignisse }, { name = "Server", bereit = portAusStartzeile({ ausgabe, ereignisse }) } = {}) {
  const ergebnis = await bereitOderBeendet(kind, bereit);
  if ("bereit" in ergebnis) {
    eigenesEndeMerken(kind, ausgabe);
    return ergebnis.bereit;
  }
  throw new Error(`${name} vorzeitig beendet (code ${ergebnis.code}). Ausgabe:\n${ausgabe.text}`);
}
