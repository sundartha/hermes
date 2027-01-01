const UNBEKANNTE_FEHLERART = "unbekannt";

interface Verzug {
  taktVerzugMs: number;
  hoechstVerzugMs: number;
  grenzeMs: number;
}

const feld = (wert: unknown, name: string): unknown => Reflect.get(Object(wert), name);

export function fehlerart(fehler: unknown): string {
  const code = feld(feld(fehler, "cause"), "code") ?? feld(fehler, "code");
  const name: unknown = feld(fehler, "name") ?? UNBEKANNTE_FEHLERART;
  return typeof code === "string" ? code : String(name);
}

export function verzugUeberGrenze({ taktVerzugMs, hoechstVerzugMs, grenzeMs }: Verzug): boolean {
  return taktVerzugMs > grenzeMs || hoechstVerzugMs > grenzeMs;
}
