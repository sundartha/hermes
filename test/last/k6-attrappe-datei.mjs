import { copyFileSync } from "node:fs";

const PRAEFIX = "LAST_ERGEBNIS=";
const MESSUNG_STELLE = 2;
const ergebnisDatei = process.argv.find((argument) => argument.startsWith(PRAEFIX)).slice(PRAEFIX.length);
copyFileSync(process.argv[MESSUNG_STELLE], ergebnisDatei);
