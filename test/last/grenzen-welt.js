import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { fuehreStagingLastlaufAus, meldeLauf } from "../../scripts/last/staging.mjs";
import { STAGING_ADRESSE, STAGING_DIENST } from "../../scripts/last/ziel.mjs";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { DATENBANK_ADRESSE, gestellterBestand } from "./bestand-welt.js";

const K6_ATTRAPPE = fileURLToPath(new URL("./k6-attrappe-kundenweg.mjs", import.meta.url));
const ERSATZ = "https://ersatz-last.example.invalid";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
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
export const DAUER_WEG = { dienst: "elevenlabs", methode: "POST", vorlage: "/ersatz/gespraechsdauer" };
export const GESUND = Object.freeze({ cpu: 5, rueckfrageAnteil: 10, fehlerquote: 0 });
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
export const UMGEBUNG = Object.freeze({
  STAGING_STATUS_TOKEN: "status-token-nur-im-test-0123456789abcdef",
  STAGING_ERSATZ_ZUGANG: ERSATZ_ZUGANG_TESTWERT,
  STAGING_ERSATZ_ADRESSE: ERSATZ,
  GITHUB_SHA: COMMIT,
  STAGING_METRIK_URL: "https://metriken.example.invalid",
  STAGING_METRIK_TOKEN: "metrik-token-nur-im-test",
});

const json = (wert) => new Response(JSON.stringify(wert), { status: HTTP_OK });

const RUNDE = "hermes_deadline_round_max_milliseconds";
const VERSAEUMT = "hermes_call_deadline_missed_total";
export const LAUFZEIT_S = 2400;
const KURZ_NACH_BEGINN_S = 2300;
const SEKUNDEN_JE = Object.freeze({ s: 1, m: 60, h: 3600 });
const MATCHER = /(\w+)\s*(=~|!~|!=|=)\s*"((?:[^"\\]|\\.)*)"/g;
const PRUEFE = {
  "=": (wert, soll) => wert === soll,
  "!=": (wert, soll) => wert !== soll,
  "=~": (wert, soll) => new RegExp(`^(?:${soll})$`).test(wert),
  "!~": (wert, soll) => !new RegExp(`^(?:${soll})$`).test(wert),
};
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

function trifftZu(frage, { instance }) {
  return [...frage.matchAll(MATCHER)].every(([, label, art, roh]) => PRUEFE[art](label === "instance" ? instance : "", JSON.parse(`"${roh}"`)));
}

function werteImFenster(frage, reihen) {
  const [, zahl, einheit] = /\[(\d+)([smh])/.exec(frage) ?? [];
  const fensterS = zahl === undefined ? 0 : Number(zahl) * SEKUNDEN_JE[einheit];
  const istZaehler = frage.includes(VERSAEUMT);
  const ausgewertet = istZaehler ? /increase\(/.test(frage) : /max_over_time\(/.test(frage);
  const ohneAuswertung = istZaehler ? (wert) => ZAEHLERSTAND_VOR_DEM_LAUF + wert : () => LETZTE_RUNDE_MS;
  const ausserhalb = istZaehler ? 0 : LETZTE_RUNDE_MS;
  return reihen.map(({ wert, vorS = KURZ_NACH_BEGINN_S }) => {
    if (!ausgewertet) return ohneAuswertung(wert);
    return vorS <= fensterS ? wert : ausserhalb;
  });
}

function fasseReihenZusammen(frage, werte) {
  if (werte.length === 0) return /or\s+vector\(0\)/.test(frage) ? [0] : [];
  if (/\bsum\b/.test(frage)) return [werte.reduce((summe, wert) => summe + wert, 0)];
  return /\bmax\b/.test(frage) ? [Math.max(...werte)] : werte;
}

export function grafana({ runden = RUHIGE_RUNDEN, versaeumt = OHNE_VERSAEUMNIS } = {}) {
  return (frage) => {
    const reihen = frage.includes(VERSAEUMT) ? versaeumt : frage.includes(RUNDE) ? runden : [];
    const werte = werteImFenster(frage, reihen.filter((reihe) => trifftZu(frage, reihe)));
    const result = fasseReihenZusammen(frage, werte).map((wert) => ({ metric: {}, value: [0, String(wert)] }));
    return json({ status: "success", data: { resultType: "vector", result } });
  };
}

export function baueAbfrage({ status = GESUND, pfade = [DAUER_WEG], hermes = { grenzen: WIRKSAM }, instanzen = ZWEI_INSTANZEN, gefragt = [], statusroute, metrik = grafana() } = {}) {
  let healthz = 0;
  const naechsteInstanz = () => instanzen[healthz++ % instanzen.length];
  const wege = {
    [`${STAGING_ADRESSE}/healthz`]: () => json({ ok: true, commit: COMMIT, instanz: naechsteInstanz() }),
    [`${STAGING_ADRESSE}/intern/status`]: statusroute ?? (() => new Response(JSON.stringify(hermes), { status: HTTP_OK, headers: { "x-hermes-anrufe": "attrappe" } })),
    [`${STAGING_ADRESSE}/auth/login`]: () => new Response(null, { status: HTTP_WEITERLEITUNG, headers: { location: `${ERSATZ}/user_management/authorize?state=s` } }),
    [`${ERSATZ}/status`]: () => json(status),
    [`${ERSATZ}/ersatz/pfade`]: () => json(pfade),
  };
  return async (adresse) => {
    const { origin, pathname, searchParams } = new URL(adresse);
    if (origin === UMGEBUNG.STAGING_METRIK_URL) return metrik(searchParams.get("query"));
    gefragt.push(pathname);
    return wege[`${origin}${pathname}`]();
  };
}

export async function laufe(t, { art = "grenzen", kunden = NORMALE_KUNDEN, faelle = {}, antworten } = {}) {
  const ordner = await mkdtemp(join(tmpdir(), "hermes-grenzen-"));
  t.after(() => rm(ordner, { recursive: true, force: true }));
  const protokoll = join(ordner, "protokoll.json");
  const welt = { kunden, faelle, protokoll, token: MCP_TOKEN, eigeneNummer: EIGENE_NUMMER, zusammenfassung: "Tisch reserviert", texte: TEXTE, grenzen: { stunde: JE_STUNDE, ziel: JE_ZIEL } };
  const ausgabe = [];
  const schreiben = t.mock.method(process.stderr, "write", (teil) => {
    ausgabe.push(String(teil));
    return true;
  });
  try {
    const lauf = await fuehreStagingLastlaufAus({
      umgebung: { ...UMGEBUNG, ...(art === "grenzen" ? {} : { STAGING_DATENBANK_URL: DATENBANK_ADRESSE }), ART: art },
      oeffneDatenbank: gestellterBestand(),
      abfrage: baueAbfrage(antworten),
      jetztMs: () => (existsSync(protokoll) ? START_MS + LAUFZEIT_S * MS_JE_SEKUNDE : START_MS),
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
  const lauf = fuehreStagingLastlaufAus({ umgebung: { ...umgebung, ART: "grenzen" }, abfrage: baueAbfrage(antworten), fuehreAus });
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
