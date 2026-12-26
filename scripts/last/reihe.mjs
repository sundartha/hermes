import { appendFileSync } from "node:fs";
import { env } from "node:process";

import { ART_KURZ, STAGING_ARTEN } from "./arten.mjs";

const REIHEN = Object.freeze({ nacht: [ART_KURZ, "last"], voll: STAGING_ARTEN });

function reiheFuer(was) {
  if (Object.hasOwn(REIHEN, was)) return REIHEN[was];
  if (STAGING_ARTEN.includes(was)) return [...new Set([ART_KURZ, was])];
  throw new Error(`Lasttest abgebrochen: ${JSON.stringify(was)} ist weder eine Reihe (${Object.keys(REIHEN).join(", ")}) noch eine Art (${STAGING_ARTEN.join(", ")})`);
}

try {
  const arten = reiheFuer(env.WAS ?? "");
  appendFileSync(env.GITHUB_OUTPUT, `arten=${JSON.stringify(arten)}\n`);
  console.log(`Reihe: ${arten.join(", ")}`);
} catch (fehler) {
  console.error(fehler.message);
  process.exitCode = 1;
}
