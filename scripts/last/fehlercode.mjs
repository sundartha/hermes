const GRUNDCODE = /^[A-Za-z_]+$/;

export function fehlercode(fehler) {
  const kandidaten = [fehler?.code, fehler?.cause?.code, fehler?.name];
  return kandidaten.find((wert) => typeof wert === "string" && GRUNDCODE.test(wert)) ?? "unbekannt";
}
