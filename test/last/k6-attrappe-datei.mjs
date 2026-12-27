import { copyFileSync, writeFileSync } from "node:fs";

import { MESSUNG_FERTIG } from "./gestellte-uhr.js";

const PRAEFIX = "LAST_ERGEBNIS=";
const MESSUNG_STELLE = 2;
const ergebnisDatei = process.argv.find((argument) => argument.startsWith(PRAEFIX)).slice(PRAEFIX.length);
copyFileSync(process.argv[MESSUNG_STELLE], ergebnisDatei);
writeFileSync(`${process.argv[MESSUNG_STELLE]}${MESSUNG_FERTIG}`, "");
