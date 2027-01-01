import { stelleTakt } from "./zeitquelle.ts";

export const SCHADEN_FEHLER = "fehler";
export const SCHADEN_EVENT_LOOP = "event-loop";
export const SCHADEN_POOL = "pool";

const gemeldet = new Set<string>();

export function meldeSchaden(grund: string): void {
  gemeldet.add(grund);
}

export function gemeldeterSchaden(): string | null {
  return gemeldet.values().next().value ?? null;
}

interface LoopWacheEinstellung {
  taktMs: number;
  taktJeFenster: number;
  grenzeMs: number;
  fensterFolge: number;
  uhr: () => number;
}

export function starteLoopWache({
  taktMs,
  taktJeFenster,
  grenzeMs,
  fensterFolge,
  uhr,
}: LoopWacheEinstellung): () => boolean {
  let letzterTakt = uhr();
  let taktImFenster = 0;
  let groessterVerzug = 0;
  let schlechteFenster = 0;
  stelleTakt(() => {
    const aktuell = uhr();
    groessterVerzug = Math.max(groessterVerzug, aktuell - letzterTakt - taktMs);
    letzterTakt = aktuell;
    taktImFenster += 1;
    if (taktImFenster < taktJeFenster) return;
    schlechteFenster = groessterVerzug > grenzeMs ? schlechteFenster + 1 : 0;
    taktImFenster = 0;
    groessterVerzug = 0;
  }, taktMs).unref();
  return () => schlechteFenster >= fensterFolge;
}

interface StauEinstellung {
  zustand: (() => { wartend: number } | null | undefined) | undefined;
  grenzeMs: number;
  uhr: () => number;
}

export function macheStauPruefung({ zustand, grenzeMs, uhr }: StauEinstellung): () => boolean {
  let stauSeit: number | null = null;
  return () => {
    const pool = zustand?.();
    if (!pool || pool.wartend === 0) {
      stauSeit = null;
      return false;
    }
    stauSeit ??= uhr();
    return uhr() - stauSeit >= grenzeMs;
  };
}
