import { fristSignal } from "./zeitquelle.ts";
interface AnfrageOptionen extends Omit<RequestInit, "signal"> {
  fristMs: number;
  signal?: AbortSignal | null | undefined;
}

interface Antwort<Daten> extends Omit<Response, "json"> {
  json: () => Promise<Daten>;
}

export function anfrage<Daten = unknown>(url: string | URL, optionen: AnfrageOptionen): Promise<Antwort<Daten>>;
export function anfrage(url: string | URL, optionen: AnfrageOptionen): Promise<Antwort<unknown>> {
  const { fristMs, signal, ...uebrige } = optionen;
  return fetch(url, {
    ...uebrige,
    signal: AbortSignal.any([fristSignal(fristMs), ...(signal ? [signal] : [])]),
  });
}
