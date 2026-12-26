import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { fuehreStagingLastlaufAus, meldeLauf } from "../../scripts/last/staging.mjs";
import { STAGING_ADRESSE, STAGING_DIENST } from "../../scripts/last/ziel.mjs";
import { gestellterBestand } from "./bestand-welt.js";
import { baueErsatz } from "./ersatz-attrappe.js";
import { prometheus, reihe, SENDETAKT_S } from "./prometheus-nachbau.js";
import { COMMIT, ERSATZ, messwertAntwort, UMGEBUNG } from "./staging-zugaenge.js";

export { UMGEBUNG };

const K6_ATTRAPPE = fileURLToPath(new URL("./k6-attrappe-kundenweg.mjs", import.meta.url));
export const MCP_TOKEN = "mcp-zugriff-grenzen-wert";
export const EIGENE_NUMMER = "+493012345678";
const START_MS = 1_800_000_000_000;
export const HTTP_OK = 200;
const HTTP_WEITERLEITUNG = 302;
export const TEXTE = Object.freeze({
  stundenlimit: "The hourly limit for outbound calls has been reached. No call was placed. Please try again later.",
  ziel_limit: "The repeat limit for this destination has been reached. No call was placed. Please try again later.",
  gleichzeitig_limit: "This Hermes account already has as many calls running at once as allowed. No call was placed. Please wait until a running call ends.",
  minutes:
    "The call minutes included in your plan are used up. No call was placed. For more minutes right away, upgrade your plan in the customer portal (Hermes dashboard, Billing).",
  ausgelastet: "Hermes is at capacity right now. No call was placed. Please try again in a few minutes.",
});
export const NORMALE_KUNDEN = [0, 1, 2, 3, 4, 5];
export const INSTANZ_A = "srv-last-a";
export const INSTANZ_B = "srv-last-b";
export const ZWEI_INSTANZEN = [INSTANZ_A, INSTANZ_B];
const JE_KUNDE_GLEICHZEITIG = 2;
const MS_JE_SEKUNDE = 1000;
const PLATZ_BEDARF = 60;
const RESERVE = 10;
const EIN_TAG_MS = 86_400_000;
export const PRODUKTION = Object.freeze({ MAX_CALLS_PER_HOUR: 20, PER_TARGET_WINDOW_MS: EIN_TAG_MS, MINUTEN_STARTER: 30 });
export const ZIEL_GRENZE = "PER_TARGET_CALL_CAP";
export const JE_STUNDE = PRODUKTION.MAX_CALLS_PER_HOUR;
export const JE_ZIEL = 3;
export const WIRKSAM = Object.freeze({
  ...PRODUKTION,
  [ZIEL_GRENZE]: JE_ZIEL,
  AUSGEHEND_JE_KUNDE: JE_KUNDE_GLEICHZEITIG,
  MINUTEN_PRO: 121,
  FRISTEN_TAKT_MS: 14_000,
  RATE_LIMIT_PER_MIN: 5001,
  LOGIN_RATE_LIMIT_PER_MIN: 3001,
  SERVER_INSTANCES: 2,
  ELEVENLABS_PLAETZE: PLATZ_BEDARF + RESERVE,
  ELEVENLABS_PLAETZE_RESERVE: RESERVE,
  TELNYX_PLAETZE: PLATZ_BEDARF + RESERVE + 1,
  TELNYX_PLAETZE_RESERVE: RESERVE + 1,
});

const json = (wert) => new Response(JSON.stringify(wert), { status: HTTP_OK });

const RUNDE = "hermes_deadline_round_max_milliseconds";
const VERSAEUMT = "hermes_call_deadline_missed_total";
const EVENTLOOP = "hermes_eventloop_delay_p99_milliseconds";
export const LAUFZEIT_S = 2400;
const KURZ_NACH_BEGINN_S = 2300;
export const stagingReihe = (rest) => `${STAGING_DIENST}-${rest}`;
export const PRODUKTION_REIHE = "srv-d8m0fhflk1mc73bno570-68f8bd56b6-hb8jm";
const LETZTE_RUNDE_MS = 5;
const ZAEHLERSTAND_VOR_DEM_LAUF = 500;
export const RUHIGE_RUNDEN = Object.freeze([
  { instance: stagingReihe("abc-1"), wert: 800 },
  { instance: stagingReihe("abc-2"), wert: 1200 },
]);
const OHNE_VERSAEUMNIS = Object.freeze([
  { instance: stagingReihe("abc-1"), wert: 0 },
  { instance: stagingReihe("abc-2"), wert: 0 },
]);

const jeInstanz = (eintraege) => Map.groupBy(eintraege, ({ instance }) => instance);
const rundenReihe = ([instance, eintraege]) =>
  reihe(RUNDE, { instance }, (jetztVorS) => eintraege.find(({ vorS = KURZ_NACH_BEGINN_S }) => vorS >= jetztVorS && vorS < jetztVorS + SENDETAKT_S)?.wert ?? LETZTE_RUNDE_MS);
const versaeumtReihe = ({ instance, wert }) => reihe(VERSAEUMT, { instance }, (vorS) => ZAEHLERSTAND_VOR_DEM_LAUF + (vorS <= KURZ_NACH_BEGINN_S ? wert : 0));

export function grafana({ runden = RUHIGE_RUNDEN, versaeumt = OHNE_VERSAEUMNIS } = {}) {
  return prometheus([...[...jeInstanz(runden)].map(rundenReihe), ...versaeumt.map(versaeumtReihe)]);
}

export function baueAbfrage({ ersatz = baueErsatz(), hermes = { grenzen: WIRKSAM }, instanzen = ZWEI_INSTANZEN, gefragt = [], statusroute, metrik = grafana(), jetztMs = () => START_MS } = {}) {
  let healthz = 0;
  const naechsteInstanz = () => instanzen[healthz++ % instanzen.length];
  const wege = {
    [`${STAGING_ADRESSE}/healthz`]: () => json({ ok: true, commit: COMMIT, instanz: naechsteInstanz() }),
    [`${STAGING_ADRESSE}/intern/status`]: statusroute ?? (() => new Response(JSON.stringify(hermes), { status: HTTP_OK, headers: { "x-hermes-anrufe": "attrappe" } })),
    [`${STAGING_ADRESSE}/auth/login`]: () => new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${ERSATZ}/user_management/authorize?state=s` } }),
  };
  return async (adresse, optionen) => {
    const { origin, pathname, searchParams } = new URL(adresse);
    if (origin === UMGEBUNG.STAGING_METRIK_URL) {
      const frage = searchParams.get("query");
      return frage.includes(EVENTLOOP) ? messwertAntwort() : metrik(frage, { jetztS: jetztMs() / MS_JE_SEKUNDE });
    }
    gefragt.push(pathname);
    if (origin === ERSATZ) return ersatz.abfrage(adresse, optionen);
    return wege[`${origin}${pathname}`]();
  };
}

export async function laufe(t, { art = "grenzen", kunden = NORMALE_KUNDEN, faelle = {}, antworten, umgebung = {} } = {}) {
  const ordner = await mkdtemp(join(tmpdir(), "hermes-grenzen-"));
  t.after(() => rm(ordner, { recursive: true, force: true }));
  const protokoll = join(ordner, "protokoll.json");
  const welt = { kunden, faelle, protokoll, token: MCP_TOKEN, eigeneNummer: EIGENE_NUMMER, zusammenfassung: "Tisch reserviert", texte: TEXTE, grenzen: { stunde: JE_STUNDE, ziel: JE_ZIEL } };
  const ausgabe = [];
  const schreiben = t.mock.method(process.stderr, "write", (teil) => {
    ausgabe.push(String(teil));
    return true;
  });
  const jetztMs = () => (existsSync(protokoll) ? START_MS + LAUFZEIT_S * MS_JE_SEKUNDE : START_MS);
  try {
    const lauf = await fuehreStagingLastlaufAus({
      umgebung: { ...UMGEBUNG, ART: art, ...umgebung },
      oeffneDatenbank: gestellterBestand(),
      abfrage: baueAbfrage({ ...antworten, jetztMs }),
      jetztMs,
      k6Befehl: [process.execPath, K6_ATTRAPPE, JSON.stringify(welt)],
    });
    const angehaengt = [];
    const code = meldeLauf(lauf, { GITHUB_STEP_SUMMARY: "zusammenfassung.md" }, { schreibe: () => {}, haengeAn: (_datei, text) => angehaengt.push(text), ausgabe: (text) => ausgabe.push(text) });
    const { anfragen, anrufe } = JSON.parse(await readFile(protokoll, "utf8"));
    return { ...lauf, code, zusammenfassung: angehaengt.join("\n"), anfragen, anrufe, ausgabe: ausgabe.join("") };
  } catch (fehler) {
    return assert.fail(`der Lauf ${art} endet mit einem Ergebnis, brach aber ab: ${fehler.message}\n${ausgabe.join("")}`);
  } finally {
    schreiben.mock.restore();
  }
}

export const mitWerten = (abweichend) => ({ hermes: { grenzen: { ...WIRKSAM, ...abweichend } } });

export async function abbruchVorK6(antworten, umgebung = UMGEBUNG) {
  const k6 = [];
  const fuehreAus = async (...argumente) => void k6.push(argumente);
  const lauf = fuehreStagingLastlaufAus({ umgebung: { ...umgebung, ART: "grenzen" }, abfrage: baueAbfrage(antworten), oeffneDatenbank: gestellterBestand(), fuehreAus });
  const fehler = await lauf.then(
    () => undefined,
    (grund) => grund,
  );
  assert.deepEqual(k6, [], "k6 darf nicht starten");
  assert.match(String(fehler?.message), /^Staging-Lastlauf abgebrochen: /);
  return fehler.message;
}

export const dreiKunden = (szenario) => [0, 1, 2].map((nummer) => `${szenario}-${nummer}`);
export const zellen = (zeile) => zeile.split("|").slice(1, -1).map((zelle) => zelle.trim());
export const werkzeug = ({ pfad, koerper }) => (pfad === "/mcp" ? JSON.parse(koerper).params : undefined);

export function gruendeDerGrenze(lauf, muster = /gleichzeitig/i) {
  assert.equal(lauf.urteil.gruen, false, "der Lauf ist rot");
  assert.notEqual(lauf.code, 0, "der Workflow-Schritt scheitert");
  const gruende = lauf.urteil.gruende.filter((grund) => muster.test(grund));
  assert.ok(gruende.length > 0, `ein Grund nennt die Grenze ${muster}, waren: ${lauf.urteil.gruende.join(", ")}`);
  return gruende;
}

export function pruefeKundeGenannt(gruende, kunde) {
  assert.ok(gruende.some((grund) => new RegExp(`(?<!\\w)${kunde}(?!\\w)`).test(grund)), `ein Grund nennt den Kunden ${kunde}, waren: ${gruende.join(", ")}`);
}
