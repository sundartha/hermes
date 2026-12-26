import assert from "node:assert/strict";

import { fuehreStagingLastlaufAus } from "../../scripts/last/staging.mjs";
import { STAGING_ADRESSE, STAGING_DIENST } from "../../scripts/last/ziel.mjs";
import { gestellterBestand } from "./bestand-welt.js";
import { baueErsatz, SETZEN_PFAD } from "./ersatz-attrappe.js";
import { starteErsatz, ZUGANGS_KOPF } from "./ersatz-starten.js";
import { WIRKSAM, ZWEI_INSTANZEN } from "./grenzen-welt.js";
import { COMMIT, ERSATZ, messwertAntwort, METRIK_ADRESSE, RENDER_LOKAL, UMGEBUNG } from "./staging-zugaenge.js";

const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
export const ARTEN = Object.freeze(["kurz", "last", "spitze", "dauer", "stress", "ausfall", "grenzen"]);
export const VOM_LETZTEN_LAUF = Object.freeze({ fehlerquote: 2, rueckfrageAnteil: 0, gespraechMs: 2000, wartezeiten: "aus" });
export const K6_GESTARTET = new Error("k6 gestartet");
const UHR = { jetzt: () => 0, warten: () => new Promise((weiter) => setImmediate(weiter)) };

const json = (wert, status = HTTP_OK, headers = {}) => new Response(JSON.stringify(wert), { status, headers });

export function baueStaging({ ersatz, commit = COMMIT, anrufe = "attrappe", statusHttp = HTTP_OK, metrik = () => messwertAntwort(), angefragt = [] }) {
  let abrufe = 0;
  const wege = {
    "/healthz": () => json({ commit, instanz: ZWEI_INSTANZEN[abrufe++ % ZWEI_INSTANZEN.length] }),
    "/intern/status": () => json({ grenzen: WIRKSAM }, statusHttp, anrufe === null ? {} : { "x-hermes-anrufe": anrufe }),
    "/auth/login": () => new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${ERSATZ}/user_management/authorize` } }),
  };
  return async (adresse, optionen) => {
    const { origin, pathname } = new URL(adresse);
    angefragt.push(`${origin}${pathname}`);
    if (origin === ERSATZ) return ersatz(adresse, optionen);
    if (origin === METRIK_ADRESSE) return metrik();
    assert.equal(origin, STAGING_ADRESSE);
    return wege[pathname]();
  };
}

function stelleRenderNach(t, angefragt) {
  const echtesFetch = globalThis.fetch;
  const aenderungen = [];
  t.mock.method(globalThis, "fetch", async (adresse, optionen = {}) => {
    if (!String(adresse).startsWith(`${RENDER_LOKAL}/`)) return echtesFetch(adresse, optionen);
    angefragt.push(String(adresse));
    if ((optionen.method ?? "GET") !== "GET") aenderungen.push(String(adresse));
    return json({ id: STAGING_DIENST, ownerId: "tea-erfunden", autoDeployTrigger: "off", serviceDetails: { url: STAGING_ADRESSE } });
  });
  return aenderungen;
}

export async function starteLauf(t, { art, umgebung = {}, ersatz = baueErsatz().abfrage, staging = {}, datenbank = {}, oeffneDatenbank, beiK6 = () => {} } = {}) {
  const angefragt = [];
  const datenbankSchritte = [];
  const render = stelleRenderNach(t, angefragt);
  const k6 = [];
  const fuehreAus = async (_befehl, konfiguration) => {
    k6.push(konfiguration);
    await beiK6();
    throw K6_GESTARTET;
  };
  const fehler = await fuehreStagingLastlaufAus({
    umgebung: { ...UMGEBUNG, ART: art, ...umgebung },
    abfrage: baueStaging({ ersatz, angefragt, ...staging }),
    oeffneDatenbank: oeffneDatenbank ?? gestellterBestand({ notiere: (schritt) => datenbankSchritte.push(schritt), ...datenbank }),
    fuehreAus,
    uhr: UHR,
  }).then(
    () => assert.fail("der Lauf endet spaetestens beim Start von k6"),
    (grund) => grund,
  );
  return { meldung: fehler.message, k6, render, angefragt, datenbankSchritte };
}

export function maengel(meldung) {
  const [, text] = /^Staging-Lastlauf abgebrochen: ([^\n]+)$/.exec(meldung) ?? assert.fail(`die Meldung ist eine Zeile und beginnt mit „Staging-Lastlauf abgebrochen: “, war: ${meldung}`);
  return text.split(" | ").map((mangel) => {
    const [, grund, satz] = /^(\w+)(?: \([\w-]+\))?: (\S+(?: \S+){3,})$/.exec(mangel) ?? assert.fail(`jeder Mangel besteht aus einem Grund und einem Satz zur Abhilfe („grund: Satz“), war: ${mangel}`);
    return { grund, satz };
  });
}

export const gruende = (meldung) => maengel(meldung).map(({ grund }) => grund);

export async function echterErsatzNachLetztemLauf(t, abweichend = {}) {
  const server = await starteErsatz(t);
  const antwort = await server.hole(SETZEN_PFAD, { method: "POST", headers: ZUGANGS_KOPF, body: JSON.stringify({ ...VOM_LETZTEN_LAUF, ...abweichend }) });
  assert.equal(antwort.status, HTTP_OK);
  const werte = async () => {
    const { fehlerquote, rueckfrageAnteil, gespraechMs, wartezeiten } = await server.status();
    return { fehlerquote, rueckfrageAnteil, gespraechMs, wartezeiten };
  };
  return { werte, abfrage: (adresse, optionen) => server.hole(new URL(adresse).pathname, optionen) };
}
