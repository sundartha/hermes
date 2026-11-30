import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { env, stdout } from "node:process";

const PIN_DATEI = "widget-versions.json";
const echtLesen = fs.readFileSync;

fs.readFileSync = (pfad, ...optionen) => {
  if (!String(pfad).endsWith(PIN_DATEI)) return echtLesen(pfad, ...optionen);
  return env.PIN_ALS_BYTES ? Buffer.from(env.PIN_INHALT) : env.PIN_INHALT;
};
syncBuiltinESMExports();

const bericht = await import("../../src/ui/registry.ts").then(
  ({ widgetPins }) => ({ pins: widgetPins() }),
  (fehler) => ({ meldung: fehler.message, ursache: fehler.cause?.name }),
);
stdout.write(`\n${JSON.stringify(bericht)}`);
