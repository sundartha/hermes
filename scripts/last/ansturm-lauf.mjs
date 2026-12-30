import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "node:process";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { beschreibeRufnummern, beschreibeWartezeit, ungueltigText, warneUngueltig } from "./ansturm-ergebnis.mjs";
import { beurteileAnsturm } from "./ansturm-urteil.mjs";
import { ladeFruehereErgebnisse, vergleichDerCommits } from "./artefakte.mjs";
import { alsText, tabelle } from "./markdown.mjs";
import { aufZehntel } from "./messwert.mjs";
import { starteAlsProgramm } from "./nachbau.mjs";

const ANZAHL_DURCHGAENGE = 5;
const DURCHGAENGE = [...Array(ANZAHL_DURCHGAENGE).keys()].map((stelle) => stelle + 1);
const MINDESTENS_GUELTIG = 3;
const JSON_EINRUECKUNG = 2;
const ARTEFAKT = "lasttest-ansturm";
const LAUF_DATEI = "lauf.json";
const MASSSTAB_ZWEIG = "master";
const HOECHSTENS_GELADEN = 30;
const HOECHSTENS_GEZAEHLT = 5;
const FRIST_STANDARD_MS = 300_000;
const FRIST_MS = Number(env.VERLAUF_FRIST_MS ?? FRIST_STANDARD_MS);
const FAST_NIEMAND_ANTEIL = 0.05;
const FAST_NIEMAND = "In dieser Größe kommt fast niemand an, eine Verschlechterung ist kaum messbar.";
const NOCH_KEIN_VERGLEICH = `Noch kein Vergleich: Unter den letzten ${HOECHSTENS_GELADEN} Läufen von ${MASSSTAB_ZWEIG} ist kein gültiger mit gleicher Größe und gleicher Zahl der Käufer.`;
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
    durchschnitt: aufZehntel(summe / angekommen.length),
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

function leseWennVergleichbar(ordner, { groesse, kaeufer }) {
  const text = leseText(join(ordner, LAUF_DATEI));
  if (!text) return undefined;
  const lauf = JSON.parse(text);
  return lauf.gueltig && lauf.kaeufer === kaeufer && isDeepStrictEqual(lauf.groesse, groesse) ? lauf : undefined;
}

function beschreibeUrteil(dieser, { rot, letzter, schwankung }) {
  if (letzter === undefined) return NOCH_KEIN_VERGLEICH;
  const [jetzt, zuvor] = [dieser, letzter].map(({ durchschnitt }) => EINE_NACHKOMMASTELLE.format(durchschnitt));
  return [
    `${rot ? "Schlechter als zuvor" : "Nicht schlechter als zuvor"}: Im Durchschnitt kamen ${jetzt} Käufer an, im letzten vergleichbaren Lauf ${zuvor}.`,
    `Die übliche Schwankung liegt bei ${schwankung} Käufern.`,
    ...(letzter.durchschnitt < letzter.kaeufer * FAST_NIEMAND_ANTEIL ? [FAST_NIEMAND] : []),
    `${vergleichDerCommits(letzter.commit, dieser.commit)}.`,
  ].join(" ");
}

async function vergleiche(dieser) {
  try {
    const fruehere = await ladeFruehereErgebnisse(ARTEFAKT, {
      zweig: MASSSTAB_ZWEIG,
      hoechstensGeladen: HOECHSTENS_GELADEN,
      hoechstensGezaehlt: HOECHSTENS_GEZAEHLT,
      fristMs: FRIST_MS,
      leseWennGezaehlt: (ordner) => leseWennVergleichbar(ordner, dieser),
    });
    const urteil = beurteileAnsturm({ dieser, fruehere });
    return { rot: urteil.rot, text: beschreibeUrteil(dieser, urteil) };
  } catch (fehler) {
    return { rot: true, text: `Der Vergleich mit früheren Läufen fehlt: ${alsText(fehler.message)}` };
  }
}

function schreibeAufDieSeite(text) {
  console.log(text);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text);
}

function gruendeOhneErgebnis({ durchgaenge }) {
  const gescheitert = durchgaenge.filter(({ ohneErgebnis }) => ohneErgebnis !== undefined);
  if (gescheitert.length === 0) return [];
  return [`Ohne Ergebnis: ${gescheitert.map(({ durchgang, ohneErgebnis }) => `Durchgang ${durchgang} (${ohneErgebnis})`).join(", ")}`];
}

async function main([ergebnisse, ablage]) {
  if (!ergebnisse || !ablage) throw new Error(AUFRUF);
  const lauf = fasseLaufZusammen(DURCHGAENGE.map((durchgang) => leseDurchgang(ergebnisse, durchgang)));
  mkdirSync(ablage, { recursive: true });
  writeFileSync(join(ablage, LAUF_DATEI), `${JSON.stringify(lauf, null, JSON_EINRUECKUNG)}\n`);
  schreibeAufDieSeite(beschreibeLauf(lauf));
  const rotWegen = gruendeOhneErgebnis(lauf);
  if (lauf.gueltig) {
    const { rot, text } = await vergleiche(lauf);
    schreibeAufDieSeite(`\n${text}\n`);
    if (rot) rotWegen.push(text);
  } else {
    console.log(warneUngueltig(lauf.grund));
  }
  if (rotWegen.length > 0) throw new Error(rotWegen.join("\n"));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await starteAlsProgramm("Zusammenfassung des Ansturms", main);
