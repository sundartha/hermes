import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { env } from "node:process";
import { setTimeout as pause } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import { festerGrund, mitDatenbank, oeffneBestandDatenbank } from "./bestand-datenbank.mjs";
import { abbruch } from "./ziel.mjs";

const ADRESSE_NAME = "STAGING_DATENBANK_URL";
const EXIT_ROT = 1;
const EXIT_GRUEN = 0;
const ARGUMENTE_AB = 2;

export const HOECHSTENS_ZEILEN = 20;
const HOECHSTENS_ZEICHEN = 200;
const LESERECHT_PAUSE_MS = 1000;
const LESERECHT_PAUSEN = 20;
const VERBORGEN = "<insufficient privilege>";
const OHNE_TEXT = "(Text nicht verfügbar)";
const ABLAGE = "abfragen";

const GRUND_LESERECHT = "abfragen_leserecht_fehlt";
const RECHT_FEHLT = "42501";
const ERWEITERUNG_FEHLT = Object.freeze(
  Object.fromEntries([RECHT_FEHLT, "55000", "0A000", "58P01"].map((code) => [code, "abfragen_erweiterung_fehlt"])),
);
const RUECKSETZRECHT_FEHLT = Object.freeze({ [RECHT_FEHLT]: "abfragen_ruecksetzrecht_fehlt" });

const DIESE_DATENBANK = "(SELECT oid FROM pg_database WHERE datname = current_database())";
const LESERECHT_SQL = `SELECT pg_has_role('pg_read_all_stats', 'USAGE') OR EXISTS (
  SELECT 1 FROM pg_stat_activity
  WHERE usesysid = (SELECT oid FROM pg_roles WHERE rolname = current_user)
    AND datid = ${DIESE_DATENBANK} AND pid <> pg_backend_pid()) AS darf`;
const ANLEGEN_SQL = "CREATE EXTENSION IF NOT EXISTS pg_stat_statements";
const PROBE_SQL = "SELECT 1 FROM pg_stat_statements LIMIT 1";
const RUECKSETZEN_SQL = `SELECT pg_stat_statements_reset(0, ${DIESE_DATENBANK}, 0)`;
const LESEN_SQL = `SELECT query, calls::float8 AS aufrufe, total_exec_time AS gesamt, max_exec_time AS hoechste
  FROM pg_stat_statements
  WHERE dbid = ${DIESE_DATENBANK} AND (query IS NULL OR query NOT LIKE '%pg_stat_statements%')`;

const ZEICHENKETTE = /'(?:[^']|'')*'/y;
const E_INHALT = /'(?:\\[\s\S]|''|[^'\\])*'/.source;
const FORTSETZUNG = /[ \t\f]*(?:--[^\r\n]*)?[\r\n](?:\s|--[^\r\n]*[\r\n])*/.source;
const E_ZEICHENKETTE = new RegExp(`[eE]${E_INHALT}(?:${FORTSETZUNG}${E_INHALT})*`, "y");
const NAME_IN_ANFUEHRUNG = /"(?:[^"]|"")*"/y;
const DOLLAR_MARKE = /\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/uy;
const PLATZHALTER_ODER_NAME = /\$\d+|[\p{L}_][\p{L}\p{N}_$]*/uy;
const ZAHL = /\.?\d(?:[eE][+-]\d|[\w.])*/y;
const EINFACHER_NAME = /^"[A-Za-z_][A-Za-z0-9_]*"$/;
const BEFEHLE_MIT_PLATZHALTERN = /^(?:select|insert|update|delete|merge|with|values)$/i;

function treffer(muster, text, ab) {
  const suche = new RegExp(muster);
  suche.lastIndex = ab;
  return suche.exec(text)?.[0];
}

function kommentarEnde(text, ab) {
  const klammern = /\/\*|\*\//g;
  klammern.lastIndex = ab;
  let tiefe = 0;
  for (let fund = klammern.exec(text); fund; fund = klammern.exec(text)) {
    tiefe += fund[0] === "/*" ? 1 : -1;
    if (tiefe === 0) return klammern.lastIndex;
  }
  return -1;
}

function dollarEnde(text, ab, marke) {
  const schluss = text.indexOf(marke, ab + marke.length);
  return schluss === -1 ? -1 : schluss + marke.length;
}

function bisEndeVon(muster) {
  return (text, ab) => {
    const fund = treffer(muster, text, ab);
    return fund === undefined ? -1 : ab + fund.length;
  };
}

const bisEndeDesAnfangs = (text, ab, anfang) => ab + anfang.length;
const unveraendert = (stueck) => stueck;
const fragezeichen = () => "?";
const leerraum = () => " ";
const nurEinfacherName = (stueck) => (EINFACHER_NAME.test(stueck) ? stueck : '"?"');

const STUECKE = Object.freeze([
  { anfang: /\/\*/y, ende: kommentarEnde, ersatz: leerraum },
  { anfang: /--[^\r\n]*/y, ende: bisEndeDesAnfangs, ersatz: leerraum },
  { anfang: /'/y, ende: bisEndeVon(ZEICHENKETTE), ersatz: fragezeichen },
  { anfang: /[eE]'/y, ende: bisEndeVon(E_ZEICHENKETTE), ersatz: fragezeichen },
  { anfang: /"/y, ende: bisEndeVon(NAME_IN_ANFUEHRUNG), ersatz: nurEinfacherName },
  { anfang: DOLLAR_MARKE, ende: dollarEnde, ersatz: fragezeichen },
  { anfang: PLATZHALTER_ODER_NAME, ende: bisEndeDesAnfangs, ersatz: unveraendert },
  { anfang: ZAHL, ende: bisEndeDesAnfangs, ersatz: fragezeichen },
  { anfang: /[\s\S]/y, ende: bisEndeDesAnfangs, ersatz: unveraendert },
]);

function naechstesStueck(text, ab) {
  for (const { anfang, ende, ersatz } of STUECKE) {
    const fund = treffer(anfang, text, ab);
    if (fund === undefined) continue;
    const bis = ende(text, ab, fund);
    return bis === -1 ? { bis } : { bis, neu: ersatz(text.slice(ab, bis)) };
  }
  return { bis: -1 };
}

function ohneWerte(text) {
  let ergebnis = "";
  for (let ab = 0; ab < text.length; ) {
    const { bis, neu } = naechstesStueck(text, ab);
    if (bis === -1) return `${ergebnis}?`;
    ergebnis += neu;
    ab = bis;
  }
  return ergebnis;
}

export function schwaerze(text) {
  const bereinigt = ohneWerte(text).trim();
  const wort = /^[(\s]*([A-Za-z]+)/.exec(bereinigt)?.[1];
  if (wort === undefined) return "?";
  if (BEFEHLE_MIT_PLATZHALTERN.test(wort) || wort === bereinigt) return bereinigt;
  return `${wort} …`;
}

function anzeigeText(gespeichert) {
  if (gespeichert === null) return OHNE_TEXT;
  return gespeichert === VERBORGEN ? VERBORGEN : schwaerze(gespeichert);
}

function zaehleZusammen(zeilen) {
  const jeText = new Map();
  for (const { text, aufrufe, gesamt, hoechste } of zeilen) {
    const summe = jeText.get(text) ?? { text, aufrufe: 0, gesamt: 0, hoechste: 0 };
    jeText.set(text, {
      text,
      aufrufe: summe.aufrufe + aufrufe,
      gesamt: summe.gesamt + gesamt,
      hoechste: Math.max(summe.hoechste, hoechste),
    });
  }
  return [...jeText.values()].sort((erste, zweite) => zweite.gesamt - erste.gesamt);
}

export function geschwaerztUndSummiert(zeilen) {
  return zaehleZusammen(zeilen.map(({ query, ...zahlen }) => ({ text: anzeigeText(query), ...zahlen })));
}

export function zelle(text) {
  const zeile = text.replace(/\s+/g, " ").replaceAll("`", "'");
  const gekuerzt = zeile.length > HOECHSTENS_ZEICHEN ? `${zeile.slice(0, HOECHSTENS_ZEICHEN)}…` : zeile;
  return `\`${gekuerzt.replaceAll("|", "\\|")}\``;
}

function tabelle(abfragen) {
  const zeilen = abfragen.slice(0, HOECHSTENS_ZEILEN).map(({ text, aufrufe, gesamt, hoechste }) => {
    const zeiten = [gesamt, gesamt / aufrufe, hoechste].map((ms) => ms.toFixed(1));
    return `| ${[zelle(text), aufrufe, ...zeiten].join(" | ")} |`;
  });
  return [
    "## Teuerste Datenbankabfragen",
    "",
    "| Abfrage | Aufrufe | Gesamtzeit (ms) | Mittlere Zeit (ms) | Höchste Zeit (ms) |",
    "|---|---:|---:|---:|---:|",
    ...zeilen,
    "",
  ].join("\n");
}

function leseAdresse({ umgebung }) {
  const adresse = (umgebung[ADRESSE_NAME] ?? "").trim();
  if (adresse === "") abbruch(`${ADRESSE_NAME}_fehlt`);
  return adresse;
}

export async function frageOhneTreibertext(datenbank, sql, gruende = {}) {
  try {
    return (await datenbank.abfrage(sql)).rows;
  } catch (fehler) {
    if (Object.hasOwn(gruende, fehler?.code)) abbruch(gruende[fehler.code]);
    throw festerGrund(fehler);
  }
}

async function pruefeLeserecht(datenbank, warte) {
  for (let pausen = 0; ; pausen += 1) {
    const [{ darf }] = await frageOhneTreibertext(datenbank, LESERECHT_SQL);
    if (darf) return;
    if (pausen === LESERECHT_PAUSEN) abbruch(GRUND_LESERECHT);
    await warte(LESERECHT_PAUSE_MS);
  }
}

export async function richteAbfragestatistikEin(datenbank) {
  await frageOhneTreibertext(datenbank, ANLEGEN_SQL, ERWEITERUNG_FEHLT);
  await frageOhneTreibertext(datenbank, PROBE_SQL, ERWEITERUNG_FEHLT);
}

export function setzeAbfragenZurueck({ oeffneDatenbank, adresse, warte }) {
  return mitDatenbank(oeffneDatenbank, adresse, async (datenbank) => {
    await pruefeLeserecht(datenbank, warte);
    await richteAbfragestatistikEin(datenbank);
    await frageOhneTreibertext(datenbank, RUECKSETZEN_SQL, RUECKSETZRECHT_FEHLT);
  });
}

function gemesseneAbfragen(kontext) {
  return mitDatenbank(kontext.oeffneDatenbank, leseAdresse(kontext), async (datenbank) =>
    geschwaerztUndSummiert(await frageOhneTreibertext(datenbank, LESEN_SQL)),
  );
}

const teilDatei = (teil) => `${ABLAGE}/teil-${teil}.json`;

async function melden(kontext) {
  schreibe(kontext, "GITHUB_STEP_SUMMARY", tabelle(await gemesseneAbfragen(kontext)));
}

async function ablegen(kontext) {
  const abfragen = await gemesseneAbfragen(kontext);
  mkdirSync(ABLAGE, { recursive: true });
  writeFileSync(teilDatei(kontext.umgebung.TEIL), JSON.stringify(abfragen));
}

function abgelegteAbfragen(teil) {
  try {
    return JSON.parse(readFileSync(teilDatei(teil), "utf8"));
  } catch {
    return null;
  }
}

async function zusammenfassen(kontext) {
  const teile = JSON.parse(kontext.umgebung.TEILE).map((teil) => ({ teil, abfragen: abgelegteAbfragen(teil) }));
  const gemessen = teile.filter(({ abfragen }) => abfragen !== null);
  const ohne = teile.filter(({ abfragen }) => abfragen === null).map(({ teil }) => teil);
  const bloecke = [];
  if (gemessen.length > 0) bloecke.push(tabelle(zaehleZusammen(gemessen.flatMap(({ abfragen }) => abfragen))));
  if (ohne.length > 0) bloecke.push(`Teile ohne Messung: ${ohne.join(", ")}\n`);
  schreibe(kontext, "GITHUB_STEP_SUMMARY", bloecke.join("\n"));
}

function schreibe(kontext, ziel, text) {
  if (kontext.umgebung[ziel]) kontext.haengeAn(kontext.umgebung[ziel], text);
}

function grundAus(fehler) {
  return fehler.grund ?? fehler.message;
}

function ohneFarbwechsel(arbeit) {
  return async (kontext) => {
    try {
      await arbeit(kontext);
    } catch (fehler) {
      const zeile = `Datenbankabfragen nicht gemessen: ${grundAus(fehler)}`;
      schreibe(kontext, "GITHUB_STEP_SUMMARY", `${zeile}\n`);
      kontext.ausgabe(zeile);
    }
    return EXIT_GRUEN;
  };
}

const MODI = Object.freeze({
  zuruecksetzen: async (kontext) => {
    try {
      await setzeAbfragenZurueck({ ...kontext, adresse: leseAdresse(kontext) });
    } catch (fehler) {
      const grund = grundAus(fehler);
      schreibe(kontext, "GITHUB_OUTPUT", `grund=${grund}\n`);
      schreibe(kontext, "GITHUB_STEP_SUMMARY", `Abfragestatistik nicht zurückgesetzt, ohne sie startet kein Lauf: ${grund}\n`);
      abbruch(grund);
    }
    return EXIT_GRUEN;
  },
  melden: ohneFarbwechsel(melden),
  ablegen: ohneFarbwechsel(ablegen),
  zusammenfassen: ohneFarbwechsel(zusammenfassen),
});

function standardWerkzeuge() {
  return {
    umgebung: env,
    oeffneDatenbank: oeffneBestandDatenbank,
    haengeAn: appendFileSync,
    ausgabe: console.log,
    warte: pause,
  };
}

export function fuehreAbfragenAus(modus, optionen = {}) {
  if (!Object.hasOwn(MODI, modus)) return Promise.reject(new Error("Staging-Lastlauf abgebrochen: modus_unbekannt"));
  return MODI[modus]({ ...standardWerkzeuge(), ...optionen });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  fuehreAbfragenAus(process.argv[ARGUMENTE_AB]).then(
    (code) => process.exit(code),
    (fehler) => {
      console.error(fehler.message);
      process.exit(EXIT_ROT);
    },
  );
}
