import { execFileSync } from "node:child_process";
import { register } from "node:module";
import { fileURLToPath } from "node:url";

const AUFTRAG_STELLE = 2;
const HTTP_OK = 200;
const MS_JE_SEKUNDE = 1000;
const ZUSTAND_PFAD = "/api/self-service/state";
const RUECKKEHR_PFAD = "/api/self-service/billing/return";
const SITZUNGS_COOKIE = "__Host-session";
const ANFRAGEN = fileURLToPath(new URL("./anfragen-gleichzeitig.mjs", import.meta.url));

const { konfig, hermes, szenario = "neukunden", anzahl = 1, nurBisAnkunft = false } = JSON.parse(process.argv[AUFTRAG_STELLE]);
const [oeffentlich] = konfig.ziele;

class KaufwegZuEnde extends Error {}

const LAST_BEGINN = 1_800_000_000_000;
const uhr = { geschlafenMs: 0 };

class Treiberzeit extends Date {
  constructor(...angaben) {
    super(...(angaben.length > 0 ? angaben : [Treiberzeit.now()]));
  }

  static now() {
    return LAST_BEGINN + uhr.geschlafenMs;
  }
}
globalThis.Date = Treiberzeit;

const sendeSynchron = (anfragen) => JSON.parse(execFileSync(process.execPath, [ANFRAGEN], { input: JSON.stringify(anfragen), encoding: "utf8" }));

function alsK6Cookies(zeilen) {
  const paare = zeilen.map((zeile) => zeile.split(";")[0].split(/=(.*)/s));
  return Object.fromEntries(paare.map(([name, value]) => [name, [{ name, value }]]));
}

const kopfWert = (kopf, gesucht) => Object.entries(kopf ?? {}).find(([name]) => name.toLowerCase() === gesucht)?.[1] ?? null;

const durchlauf = { konto: null, sitzung: null, antworten: [] };

function merkeAntwort({ pfad, kopf }, { status, body }, cookies) {
  durchlauf.antworten.push({ pfad, status, absender: kopfWert(kopf, "x-forwarded-for") });
  if (pfad === ZUSTAND_PFAD && status === HTTP_OK) durchlauf.konto = JSON.parse(body).accountEmail ?? null;
  if (pfad === RUECKKEHR_PFAD && cookies[SITZUNGS_COOKIE]) durchlauf.sitzung = `${SITZUNGS_COOKIE}=${cookies[SITZUNGS_COOKIE][0].value}`;
}

function sendeAlle(anfragen) {
  const ziele = anfragen.map(([methode, adresse, koerper, { headers: kopf }]) => {
    const beiHermes = adresse.startsWith(oeffentlich);
    return { beiHermes, methode, url: beiHermes ? `${hermes}${adresse.slice(oeffentlich.length)}` : adresse, koerper, kopf };
  });
  return sendeSynchron(ziele).map(({ setCookie, ...antwort }, stelle) => {
    const { beiHermes, url, kopf } = ziele[stelle];
    const cookies = alsK6Cookies(setCookie);
    if (beiHermes) merkeAntwort({ pfad: new URL(url).pathname, kopf }, antwort, cookies);
    return { ...antwort, cookies, timings: { duration: 1 } };
  });
}

const exec = {
  scenario: { name: szenario, iterationInTest: 0, startTime: LAST_BEGINN },
  vu: { idInTest: 1, iterationInScenario: 0 },
  instance: {
    get currentTestRunDuration() {
      return uhr.geschlafenMs;
    },
  },
};

globalThis.__k6 = {
  zaehler: [],
  trends: [],
  exec,
  schlafe: (sekunden) => {
    if (nurBisAnkunft && durchlauf.konto) throw new KaufwegZuEnde();
    uhr.geschlafenMs += sekunden * MS_JE_SEKUNDE;
  },
  antwort: (...anfrage) => sendeAlle([anfrage])[0],
  stapel: sendeAlle,
};
globalThis.__ENV = { LAST_KONFIG: "konfig", LAST_ERGEBNIS: "ergebnis" };
globalThis.open = () => JSON.stringify(konfig);
register("./k6-module-attrappe.mjs", import.meta.url);
const treiber = await import("../../scripts/last/ablaeufe.js");
const { [szenario]: profil } = treiber.options.scenarios;

function fahre(nummer) {
  uhr.geschlafenMs = 0;
  Object.assign(durchlauf, { konto: null, sitzung: null, antworten: [] });
  exec.scenario.iterationInTest = nummer;
  exec.vu.idInTest = nummer + 1;
  try {
    treiber[profil.exec]();
  } catch (fehler) {
    if (!(fehler instanceof KaufwegZuEnde)) throw fehler;
  }
  return { ...durchlauf };
}

const ergebnis = Array.from({ length: anzahl }, (_, nummer) => fahre(nummer));
process.stdout.write(`\n${JSON.stringify(ergebnis)}`);
