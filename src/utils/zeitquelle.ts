type TestUhrAuftrag = { art: "anhalten" } | { art: "vorstellen"; ms: number };

let angehalten: number | null = null;

export function jetztMs(): number {
  return angehalten ?? Date.now();
}

export function jetztDatum(): Date {
  return angehalten === null ? new Date() : new Date(angehalten);
}

export function angehalteneZeit(): string | null {
  return angehalten === null ? null : new Date(angehalten).toISOString();
}

export function schlafe(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface WarteWecker {
  faelligMs: number;
  rueckruf: () => void;
  nummer: number;
}

const HOECHSTE_VERZOEGERUNG_MS = 2_147_483_647;
const warteliste = new Map<NodeJS.Timeout, WarteWecker>();
let weckerNummer = 0;

function nichtsTun(): void {
  return undefined;
}

export function stelleWecker(rueckruf: () => void, ms: number): NodeJS.Timeout {
  if (angehalten === null || !(ms > 0)) return setTimeout(rueckruf, ms);
  const platzhalter = setTimeout(nichtsTun, HOECHSTE_VERZOEGERUNG_MS);
  warteliste.set(platzhalter, { faelligMs: angehalten + ms, rueckruf, nummer: weckerNummer++ });
  return platzhalter;
}

export function loescheWecker(wecker: NodeJS.Timeout | undefined): void {
  clearTimeout(wecker);
  if (wecker) warteliste.delete(wecker);
}

function loeseFaelligeWeckerAus(): void {
  const faellig = [...warteliste.entries()]
    .filter(([, wecker]) => wecker.faelligMs <= jetztMs())
    .sort(
      ([, erster], [, zweiter]) =>
        erster.faelligMs - zweiter.faelligMs || erster.nummer - zweiter.nummer,
    );
  for (const [platzhalter] of faellig) loescheWecker(platzhalter);
  for (const [, wecker] of faellig) wecker.rueckruf();
}

export function stelleTakt(rueckruf: () => void, ms: number): NodeJS.Timeout {
  return setInterval(rueckruf, ms);
}

export function loescheTakt(takt: NodeJS.Timeout | undefined): void {
  clearInterval(takt);
}

export function steuereTestUhr(auftrag: TestUhrAuftrag): void {
  angehalten = auftrag.art === "anhalten" ? jetztMs() : jetztMs() + auftrag.ms;
  if (auftrag.art === "vorstellen") loeseFaelligeWeckerAus();
}

export function fristSignal(ms: number): AbortSignal {
  if (angehalten === null) return AbortSignal.timeout(ms);
  const steuerung = new AbortController();
  const abbrechen = (): void => {
    steuerung.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
  };
  stelleWecker(abbrechen, ms).unref();
  return steuerung.signal;
}

export function monotonMs(): number {
  return performance.now();
}

export function monotonNs(): bigint {
  return process.hrtime.bigint();
}
