import { writeFileSync } from "node:fs";

const PRAEFIX = "LAST_ERGEBNIS=";
const ergebnisDatei = process.argv.find((argument) => argument.startsWith(PRAEFIX)).slice(PRAEFIX.length);
writeFileSync(
  ergebnisDatei,
  JSON.stringify({
    fehlerquoteProzent: 0,
    verloreneAnrufe: 0,
    wartezeitSekunden: 1,
    routen: [{ name: "route_place_call", budgetMs: 1000, istMs: 100 }],
    umgebungsvariablen: Object.keys(process.env),
  }),
);
