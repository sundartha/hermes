import { warteAuf } from "./instanz-ausgabe.js";

export const ANTWORTFRIST_MS = 5_000;

const LESEN = ["arrayBuffer", "json", "text"];

export function fristSignal({ wartezeitMs = 0 } = {}) {
  return AbortSignal.timeout(wartezeitMs + ANTWORTFRIST_MS);
}

function gegenstelle({ method, path, remoteAddress }) {
  if (path === undefined) return `der Verbindung zu ${remoteAddress}`;
  const [pfad] = path.split("?");
  return `${method} ${pfad}`;
}

export function mitAntwortfrist(anfrage) {
  void warteAuf(
    () => `Antwort auf ${gegenstelle(anfrage)}`,
    (stelle) =>
      new Promise((fertig) => {
        stelle.addEventListener("abort", () => anfrage.destroy(stelle.reason), { once: true });
        anfrage.once("close", fertig);
      }),
  );
  return anfrage;
}

export async function abrufMitFrist(url, optionen = {}) {
  const abbruch = new AbortController();
  const signal = AbortSignal.any([abbruch.signal, ...(optionen.signal ? [optionen.signal] : [])]);
  const was = () => `Antwort auf ${(optionen.method ?? "GET").toUpperCase()} ${new URL(url).pathname}`;
  const mitWartestelle = (arbeit) =>
    warteAuf(
      was,
      (stelle) => {
        stelle.addEventListener("abort", () => abbruch.abort(stelle.reason), { once: true });
        return arbeit();
      },
      optionen.signal,
    );
  const antwort = await mitWartestelle(() => fetch(url, { ...optionen, signal }));
  for (const name of LESEN) {
    const lesen = antwort[name].bind(antwort);
    antwort[name] = () => mitWartestelle(lesen);
  }
  return antwort;
}
