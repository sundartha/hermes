import { AsyncLocalStorage } from "node:async_hooks";

export interface Zeitanteile {
  anbieterMs?: number;
  datenbankMs?: number;
}

const kontext = new AsyncLocalStorage<Zeitanteile>();

export function mitZeitanteilen<T>(anteile: Zeitanteile, aufruf: () => T): T {
  return kontext.run(anteile, aufruf);
}

export function addiereZeitanteil(art: keyof Zeitanteile, dauerMs: number): void {
  const anteile = kontext.getStore();
  if (anteile) anteile[art] = (anteile[art] ?? 0) + dauerMs;
}
