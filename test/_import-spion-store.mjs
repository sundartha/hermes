import { registerHooks } from "node:module";

export const SPION_MARKE = "IMPORT-SPION src/store/eingang.js geladen";
export const PG_SPEICHER_MARKE = "IMPORT-SPION src/store/pg.js geladen";
const STORE_MODUL_ENDUNG = "/src/store/eingang.js";
const PG_SPEICHER_ENDUNG = "/src/store/pg.js";

registerHooks({
  resolve(spezifizierer, kontext, weiter) {
    const ergebnis = weiter(spezifizierer, kontext);
    if (ergebnis.url.endsWith(STORE_MODUL_ENDUNG)) process.stderr.write(`${SPION_MARKE}\n`);
    if (ergebnis.url.endsWith(PG_SPEICHER_ENDUNG)) process.stderr.write(`${PG_SPEICHER_MARKE}\n`);
    return ergebnis;
  },
});
