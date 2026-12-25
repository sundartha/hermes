import { relative } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const laufendeAusgaben = new Set();

export const attrappenFehler = new Set();

const aufgehobeneAusgaben = new Set();
const aufgehobeneFehler = new Set();

export function hebeAusgabenAuf() {
  laufendeAusgaben.forEach((ausgabe) => aufgehobeneAusgaben.add(ausgabe));
  attrappenFehler.forEach((fehler) => aufgehobeneFehler.add(fehler));
}

export function entnimmAufgehobeneAusgaben() {
  const instanzen = [...aufgehobeneAusgaben].map(
    (ausgabe, index) => `--- Ausgabe Instanz ${index + 1} ---\n${ausgabe.text}`,
  );
  const fehler = aufgehobeneFehler.size > 0 ? ["Fehler der Attrappe:", ...aufgehobeneFehler] : [];
  aufgehobeneAusgaben.clear();
  aufgehobeneFehler.clear();
  return [...instanzen, ...fehler].join("\n");
}

const EIGENE_DATEIEN = /\/test\/(?:gemeinsam\/instanz-ausgabe|pg-helpers)\.js$/;
const TESTDATEI = /\.test\.[jt]s$/;
const STAPELZEILE = /\(?(file:\/\/\/.+|\/.+):(\d+):\d+\)?$/;
const LETZTE_ZEILEN = 20;
const MAX_ZEILENLAENGE = 200;

const offeneStellen = new Set();
const abgelaufeneStellen = new WeakMap();

function aufrufort(stapel) {
  const orte = stapel.split("\n").flatMap((zeile) => {
    const [, ort, nummer] = STAPELZEILE.exec(zeile) ?? [];
    if (!ort) return [];
    const datei = ort.startsWith("file:") ? fileURLToPath(ort) : ort;
    return EIGENE_DATEIEN.test(datei) ? [] : [{ datei, nummer }];
  });
  const ort = orte.find(({ datei }) => TESTDATEI.test(datei)) ?? orte[0];
  return ort ? `${relative(process.cwd(), ort.datei)}:${ort.nummer}` : "unbekannter Ort";
}

function merkeAbgelaufen(signal, stelle) {
  abgelaufeneStellen.set(signal, [...(abgelaufeneStellen.get(signal) ?? []), stelle]);
}

export async function warteAuf(was, arbeit, signal) {
  const abbruch = new AbortController();
  const stelle = { was, stapel: new Error("Aufrufort der Wartestelle").stack, abbruch };
  const weitergeben = () => abbruch.abort(signal.reason);
  if (signal?.aborted) weitergeben();
  signal?.addEventListener("abort", weitergeben, { once: true });
  offeneStellen.add(stelle);
  try {
    return await arbeit(abbruch.signal);
  } finally {
    signal?.removeEventListener("abort", weitergeben);
    if (offeneStellen.delete(stelle) && signal?.aborted) merkeAbgelaufen(signal, stelle);
  }
}

function letzteZeilen(text) {
  const zeilen = text.trimEnd().split("\n");
  return zeilen.slice(-LETZTE_ZEILEN).map((zeile) => `    ${zeile.slice(0, MAX_ZEILENLAENGE)}`);
}

function hermesZeilen() {
  return [...laufendeAusgaben].flatMap(({ text }, index) => [`  Hermes ${index + 1}, letzte Zeilen:`, ...letzteZeilen(text)]);
}

export function wartestand(signal) {
  const stellen = [...(abgelaufeneStellen.get(signal) ?? []), ...offeneStellen];
  const wartend = stellen.map(({ was, stapel }) => `  wartet auf: ${was()} (${aufrufort(stapel)})`);
  return [...hermesZeilen(), ...(wartend.length > 0 ? wartend : ["  keine Wartestelle gemeldet"])].join("\n");
}

export function brichOffeneStellenAb(grund) {
  const stellen = [...offeneStellen];
  offeneStellen.clear();
  for (const { abbruch } of stellen) abbruch.abort(grund);
}
