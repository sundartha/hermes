import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "node:process";
import { pathToFileURL } from "node:url";

import { beschreibeRufnummern, beschreibeWartezeit, ungueltigText, warneUngueltig } from "./ansturm-ergebnis.mjs";
import { alsText, tabelle } from "./markdown.mjs";
import { starteAlsProgramm } from "./nachbau.mjs";

const ANZAHL_DURCHGAENGE = 5;
const DURCHGAENGE = [...Array(ANZAHL_DURCHGAENGE).keys()].map((stelle) => stelle + 1);
const MINDESTENS_GUELTIG = 3;
const ZEHNTEL = 10;
const JSON_EINRUECKUNG = 2;
const NICHTS_ABGELEGT = "hat nichts abgelegt";
const OHNE_WERT = "–";
const SPALTEN = ["Durchgang", "Angekommen", "Wartezeit nach dem Bezahlen", "Rufnummern", "Ergebnis"];
const AUFRUF = "Aufruf: ansturm-lauf.mjs <Ordner mit durchgang-1 bis durchgang-5> <Ordner für lauf.json>";
const EINE_NACHKOMMASTELLE = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1, useGrouping: false });

export function fasseDurchgaengeZusammen(durchgaenge) {
  const angekommen = durchgaenge.filter(({ gueltig }) => gueltig).map((durchgang) => durchgang.angekommen);
  if (angekommen.length < MINDESTENS_GUELTIG) {
    return { gueltig: false, grund: `nur ${angekommen.length} von ${durchgaenge.length} Durchgängen sind gültig` };
  }
  const summe = angekommen.reduce((gesamt, anzahl) => gesamt + anzahl, 0);
  return {
    gueltig: true,
    durchschnitt: Math.round((summe / angekommen.length) * ZEHNTEL) / ZEHNTEL,
    abstand: Math.max(...angekommen) - Math.min(...angekommen),
  };
}

const leseText = (datei) => (existsSync(datei) ? readFileSync(datei, "utf8") : "");

function leseDurchgang(ordner, durchgang) {
  const ablage = join(ordner, `durchgang-${durchgang}`);
  const ergebnis = leseText(join(ablage, "ergebnis.json"));
  if (ergebnis) return { durchgang, ...JSON.parse(ergebnis) };
  const letzteZeile = leseText(join(ablage, "bericht.md")).trimEnd().split("\n").at(-1);
  return { durchgang, gueltig: false, ohneErgebnis: letzteZeile || NICHTS_ABGELEGT };
}

function fasseLaufZusammen(gelesen) {
  const { commit, groesse, kaeufer } = gelesen.find(({ ohneErgebnis }) => ohneErgebnis === undefined) ?? {};
  const durchgaenge = gelesen.map((durchgang) => ({ ...durchgang, commit: undefined, groesse: undefined, kaeufer: undefined }));
  return { commit, groesse, kaeufer, ...fasseDurchgaengeZusammen(durchgaenge), durchgaenge };
}

function zeileFuer(durchgang) {
  const { durchgang: nummer, ohneErgebnis, gueltig, grund, angekommen } = durchgang;
  if (ohneErgebnis !== undefined) return [nummer, OHNE_WERT, OHNE_WERT, OHNE_WERT, alsText(ohneErgebnis)];
  return [nummer, angekommen, beschreibeWartezeit(durchgang), beschreibeRufnummern(durchgang), gueltig ? "gültig" : ungueltigText(grund)].map(alsText);
}

function beschreibeLauf({ gueltig, grund, kaeufer, durchschnitt, abstand, durchgaenge }) {
  const ankunft = `Im Durchschnitt kamen ${EINE_NACHKOMMASTELLE.format(durchschnitt)} von ${kaeufer} Käufern angemeldet in ihrem Konto an. Zwischen dem besten und dem schlechtesten gültigen Durchgang liegen ${abstand} Käufer.`;
  return `${gueltig ? ankunft : ungueltigText(grund)}\n\n${tabelle(SPALTEN, durchgaenge.map(zeileFuer))}\n`;
}

function main([ergebnisse, ablage]) {
  if (!ergebnisse || !ablage) throw new Error(AUFRUF);
  const lauf = fasseLaufZusammen(DURCHGAENGE.map((durchgang) => leseDurchgang(ergebnisse, durchgang)));
  mkdirSync(ablage, { recursive: true });
  writeFileSync(join(ablage, "lauf.json"), `${JSON.stringify(lauf, null, JSON_EINRUECKUNG)}\n`);
  const seite = beschreibeLauf(lauf);
  console.log(seite);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, seite);
  if (!lauf.gueltig) console.log(warneUngueltig(lauf.grund));
  const gescheitert = lauf.durchgaenge.filter(({ ohneErgebnis }) => ohneErgebnis !== undefined);
  if (gescheitert.length > 0) throw new Error(`Ohne Ergebnis: ${gescheitert.map(({ durchgang, ohneErgebnis }) => `Durchgang ${durchgang} (${ohneErgebnis})`).join(", ")}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await starteAlsProgramm("Zusammenfassung des Ansturms", main);
