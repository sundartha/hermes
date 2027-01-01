const UNBEKANNTE_FEHLERART = "unbekannt";

const feld = (wert, name) => Reflect.get(Object(wert), name);

export function fehlerart(fehler) {
  const code = feld(feld(fehler, "cause"), "code") ?? feld(fehler, "code");
  const name = feld(fehler, "name") ?? UNBEKANNTE_FEHLERART;
  return typeof code === "string" ? code : String(name);
}

export function verzugUeberGrenze({ taktVerzugMs, hoechstVerzugMs, grenzeMs }) {
  return taktVerzugMs > grenzeMs || hoechstVerzugMs > grenzeMs;
}
