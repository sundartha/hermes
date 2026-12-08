type TestUhrAuftrag = { art: "anhalten" } | { art: "vorstellen"; ms: number };

let angehalten: number | null = null;

export function jetztMs(): number {
  return angehalten ?? Date.now();
}

export function jetztDatum(): Date {
  return angehalten === null ? new Date() : new Date(angehalten);
}

export function schlafe(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function steuereTestUhr(auftrag: TestUhrAuftrag): void {
  angehalten = auftrag.art === "anhalten" ? jetztMs() : jetztMs() + auftrag.ms;
}
