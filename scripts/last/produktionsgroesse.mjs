import { appendFileSync } from "node:fs";
import { env } from "node:process";
import { pathToFileURL } from "node:url";

import { leseProduktionsStand } from "./umgebungsstand.mjs";

const PLAN = /^(\d+(?:\.\d+)?)c-(\d+)(mb|gb?)$/;
const MB_JE_GB = 1024;
const NEUER_NAME_DES_DATENBANKPLANS = new Map([
  ["basic_256mb", "0.1c-256mb"],
  ["basic_1gb", "0.5c-1g"],
  ["pro_4gb", "1c-4g"],
  ["basic_4gb", "2c-4g"],
]);

export function groesseAusPlan(plan) {
  if (plan.nichtGemessen !== undefined) throw new Error(plan.nichtGemessen);
  const [, cpu, speicher, einheit] = PLAN.exec(NEUER_NAME_DES_DATENBANKPLANS.get(plan) ?? plan) ?? [];
  const groesse = { cpu: Number(cpu), speicherMb: Number(speicher) * (einheit === "mb" ? 1 : MB_JE_GB) };
  if (!(groesse.cpu > 0 && groesse.speicherMb > 0)) throw new Error(`der Plan „${plan}“ nennt keine CPU und keinen Speicher wie „0.5c-512mb“`);
  return groesse;
}

function lies(name, wert, umrechnung) {
  try {
    return umrechnung(wert);
  } catch (fehler) {
    throw new Error(`Die Größe der Produktion ist nicht lesbar, ${name}: ${fehler.message}`, { cause: fehler });
  }
}

function anzahlAus(instanzen) {
  if (instanzen.nichtGemessen !== undefined) throw new Error(instanzen.nichtGemessen);
  return instanzen;
}

async function main() {
  const { serverPlan, instanzen, datenbankPlan } = await leseProduktionsStand(env);
  const groesse = {
    server: { anzahl: lies("Zahl der Server", instanzen, anzahlAus), ...lies("Server", serverPlan, groesseAusPlan) },
    datenbank: lies("Datenbank", datenbankPlan, groesseAusPlan),
  };
  appendFileSync(env.GITHUB_OUTPUT, `groesse=${JSON.stringify(groesse)}\n`);
  console.log(`Größe der Produktion: ${JSON.stringify(groesse)}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    await main();
  } catch (fehler) {
    console.error(fehler.message);
    process.exitCode = 1;
  }
}
