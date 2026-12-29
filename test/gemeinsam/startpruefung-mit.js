import { BASE_ENV } from "../helpers.js";
import { fehlerausgabeVonAsync } from "./fehlerausgabe.js";
import { konfigurationMit } from "./konfiguration-mit.js";

const LAUFFAEHIG = Object.freeze({ ...BASE_ENV, MINUTEN_BESTAND_STARTER: "30", DATABASE_URL: "postgres://startpruefung.invalid/hermes" });

export async function startpruefungMit(umgebung, ladeFrisch) {
  let startet;
  const zeilen = await fehlerausgabeVonAsync(() =>
    konfigurationMit({ ...LAUFFAEHIG, ...umgebung }, async () => {
      startet = (await ladeFrisch()).assertConfig();
    }),
  );
  const ausgabe = zeilen.join("\n");
  return { startet, ausgabe, befunde: ausgabe.split("\n").filter((zeile) => zeile.startsWith("  - ")) };
}
