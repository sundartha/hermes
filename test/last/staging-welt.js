import assert from "node:assert/strict";

import { fuehreStagingLastlaufAus } from "../../scripts/last/staging.mjs";
import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { gestellterBestand } from "./bestand-welt.js";
import { baueErsatz, SETZEN_PFAD } from "./ersatz-attrappe.js";
import { starteErsatz, ZUGANGS_KOPF } from "./ersatz-starten.js";
import { instanzenDerArt, renderAntwort, statusAntwort, werteDerArt } from "./staging-soll.js";
import { COMMIT, ERSATZ, messwertAntwort, METRIK_ADRESSE, RENDER_LOKAL, UMGEBUNG } from "./staging-zugaenge.js";

const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
export const ARTEN = Object.freeze(["kurz", "last", "spitze", "dauer", "stress", "ausfall", "aufraeumen", "grenzen", "skalieren"]);
export const VOM_LETZTEN_LAUF = Object.freeze({ fehlerquote: 2, rueckfrageAnteil: 0, gespraechMs: 2000, wartezeiten: "aus", stripeGrenzen: "echt" });
export const K6_GESTARTET = new Error("k6 gestartet");

const json = (wert) => new Response(JSON.stringify(wert), { status: HTTP_OK });

const GESUND = Object.freeze({ commit: COMMIT, anrufe: "attrappe", statusHttp: HTTP_OK, datenbank: true, loginZiel: ERSATZ });

export function baueStaging({
  art,
  ersatz,
  instanzen = instanzenDerArt(art),
  werte = {},
  jeInstanz = {},
  lage = () => ({ instanzen, jeInstanz }),
  metrik = () => messwertAntwort(),
  angefragt = [],
  ...fuerAlle
}) {
  const abrufe = { healthz: 0, status: 0, login: 0 };
  const naechster = (weg) => {
    const jetzt = lage();
    const instanz = jetzt.instanzen[abrufe[weg]++ % jetzt.instanzen.length];
    const eigene = jetzt.jeInstanz[instanz];
    return { ...GESUND, ...fuerAlle, instanz, ...eigene, grenzen: { ...werteDerArt(art), ...werte, ...eigene?.werte } };
  };
  const wege = {
    "/healthz": () => {
      const { commit: laeuft, instanz, healthz } = naechster("healthz");
      return healthz?.() ?? json({ ok: true, commit: laeuft, instanz });
    },
    "/intern/status": () => {
      const { ohneInstanz, instanz, statusHttp: status, ...stand } = naechster("status");
      return statusAntwort({ ...stand, status, instanz: ohneInstanz ? null : instanz });
    },
    "/auth/login": () => new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${naechster("login").loginZiel}/user_management/authorize` } }),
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

export function stelleRenderNach(t, angefragt, fall) {
  const echtesFetch = globalThis.fetch;
  const aenderungen = [];
  t.mock.method(globalThis, "fetch", async (adresse, optionen = {}) => {
    if (!String(adresse).startsWith(`${RENDER_LOKAL}/`)) return echtesFetch(adresse, optionen);
    angefragt.push(String(adresse));
    if ((optionen.method ?? "GET") !== "GET") aenderungen.push(String(adresse));
    return fall.antwort?.(adresse, optionen) ?? renderAntwort(adresse, fall);
  });
  return aenderungen;
}

export function stelleUhr() {
  const stand = { jetzt: 0, pausen: [] };
  return {
    stand,
    jetzt: () => stand.jetzt,
    warten: (ms) => {
      stand.jetzt += ms;
      stand.pausen.push(ms);
      return new Promise((weiter) => setImmediate(weiter));
    },
  };
}

export async function starteLauf(t, { art, umgebung = {}, ersatz = baueErsatz().abfrage, staging = {}, beiRender = {}, datenbank = {}, oeffneDatenbank, beiK6 = () => {}, uhr = stelleUhr() } = {}) {
  const angefragt = [];
  const datenbankSchritte = [];
  const render = stelleRenderNach(t, angefragt, { art, ...beiRender });
  let pausenVorK6;
  const k6 = [];
  const fuehreAus = async (_befehl, konfiguration) => {
    k6.push(konfiguration);
    pausenVorK6 ??= [...uhr.stand.pausen];
    await beiK6();
    throw K6_GESTARTET;
  };
  const fehler = await fuehreStagingLastlaufAus({
    umgebung: { ...UMGEBUNG, ART: art, ...umgebung },
    abfrage: baueStaging({ art, ersatz, angefragt, ...staging }),
    oeffneDatenbank: oeffneDatenbank ?? gestellterBestand({ notiere: (schritt) => datenbankSchritte.push(schritt), ...datenbank }),
    fuehreAus,
    uhr,
  }).then(
    () => assert.fail("der Lauf endet spaetestens beim Start von k6"),
    (grund) => grund,
  );
  return { meldung: fehler.message, k6, render, angefragt, datenbankSchritte, pausenVorK6 };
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
  const server = await starteErsatz(t, { RENDER_GIT_COMMIT: COMMIT });
  const antwort = await server.hole(SETZEN_PFAD, { method: "POST", headers: ZUGANGS_KOPF, body: JSON.stringify({ ...VOM_LETZTEN_LAUF, ...abweichend }) });
  assert.equal(antwort.status, HTTP_OK);
  const werte = async () => {
    const { fehlerquote, rueckfrageAnteil, gespraechMs, wartezeiten, stripeGrenzen } = await server.status();
    return { fehlerquote, rueckfrageAnteil, gespraechMs, wartezeiten, stripeGrenzen };
  };
  return { werte, abfrage: (adresse, optionen) => server.hole(new URL(adresse).pathname, optionen) };
}
