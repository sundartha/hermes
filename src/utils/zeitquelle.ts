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

export function stelleWecker(rueckruf: () => void, ms: number): NodeJS.Timeout {
  return setTimeout(rueckruf, ms);
}

export function loescheWecker(wecker: NodeJS.Timeout | undefined): void {
  clearTimeout(wecker);
}

export function stelleTakt(rueckruf: () => void, ms: number): NodeJS.Timeout {
  return setInterval(rueckruf, ms);
}

export function loescheTakt(takt: NodeJS.Timeout | undefined): void {
  clearInterval(takt);
}

export function steuereTestUhr(auftrag: TestUhrAuftrag): void {
  angehalten = auftrag.art === "anhalten" ? jetztMs() : jetztMs() + auftrag.ms;
}

export function fristSignal(ms: number): AbortSignal {
  return AbortSignal.timeout(ms);
}

export function monotonMs(): number {
  return performance.now();
}

export function monotonNs(): bigint {
  return process.hrtime.bigint();
}
