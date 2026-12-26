import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { STUFEN, teileVon } from "../../scripts/last/bestand-stufen.mjs";

const [, , mitschrift, scheitert, , ...argumente] = process.argv;
const text = { type: "string" };
const { values } = parseArgs({ args: argumente, options: { stufe: text, teil: { ...text, default: "0" }, vorher: text, ziel: text } });
const { stufe, vorher, ziel } = values;
const teil = Number(values.teil);
appendFileSync(mitschrift, `${JSON.stringify({ stufe, teil })}\n`);

if (!STUFEN[stufe]) throw new Error(`Die Stufe ${stufe} gibt es nicht`);
if (String(teil) === scheitert) throw new Error(`Probe: Teil ${teil} scheitert`);
const lies = (name) => JSON.parse(readFileSync(join(vorher, name), "utf8"));
const bisher = teil === 0 ? { teile: [], kunden: 0 } : { teile: lies("bestand.dump"), kunden: lies("beschreibung.json").kunden };
const kunden = bisher.kunden + teileVon(stufe)[teil].kunden;

mkdirSync(ziel, { recursive: true });
if (readdirSync(ziel).length > 0) throw new Error(`Der Zielordner ${ziel} ist nicht leer`);
writeFileSync(join(ziel, "bestand.dump"), JSON.stringify([...bisher.teile, teil]));
writeFileSync(join(ziel, "beschreibung.json"), JSON.stringify({ stufe, kunden, anrufe: kunden * STUFEN[stufe].anrufe }));
