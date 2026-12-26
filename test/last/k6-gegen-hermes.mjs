import { execFileSync } from "node:child_process";
import { register } from "node:module";
import { fileURLToPath } from "node:url";

const AUFTRAG_STELLE = 2;
const ANFRAGE = fileURLToPath(new URL("./anfrage-einzeln.mjs", import.meta.url));

const { konfig, hermes } = JSON.parse(process.argv[AUFTRAG_STELLE]);
const [oeffentlich] = konfig.ziele;

const sendeSynchron = (anfrage) => JSON.parse(execFileSync(process.execPath, [ANFRAGE], { input: JSON.stringify(anfrage), encoding: "utf8" }));

function alsK6Cookies(zeilen) {
  const paare = zeilen.map((zeile) => zeile.split(";")[0].split(/=(.*)/s));
  return Object.fromEntries(paare.map(([name, value]) => [name, [{ name, value }]]));
}

globalThis.__k6 = {
  zaehler: [],
  trends: [],
  exec: { scenario: { name: "neukunden", iterationInTest: 0 }, vu: { idInTest: 1, iterationInScenario: 0 } },
  antwort: (...argumente) => {
    const [methode, adresse, koerper, optionen] = argumente;
    const url = adresse.startsWith(oeffentlich) ? `${hermes}${adresse.slice(oeffentlich.length)}` : adresse;
    const { setCookie, ...antwort } = sendeSynchron({ methode, url, koerper, kopf: optionen.headers });
    return { ...antwort, cookies: alsK6Cookies(setCookie), timings: { duration: 1 } };
  },
};
globalThis.__ENV = { LAST_KONFIG: "konfig", LAST_ERGEBNIS: "ergebnis" };
globalThis.open = () => JSON.stringify(konfig);
register("./k6-module-attrappe.mjs", import.meta.url);
const treiber = await import("../../scripts/last/ablaeufe.js");
const { neukunden } = treiber.options.scenarios;
treiber[neukunden.exec]();
