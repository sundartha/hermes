import { STUFEN } from "../last/bestand-stufen.mjs";

export const HTTP_OK = 200;
export const HTTP_ANGELEGT = 201;
export const HTTP_UNGUELTIG = 400;
export const HTTP_FEHLER = 500;
export const HTTP_NICHT_BERECHTIGT = 401;
export const HTTP_NICHT_BEZAHLT = 402;
export const HTTP_NICHT_GEFUNDEN = 404;
export const HTTP_ZU_GROSS = 413;
export const HTTP_NICHT_VERARBEITBAR = 422;
export const HTTP_NICHT_UMGESETZT = 501;

const HERMES_FRIST_MS = 30_000;
const ZUSTELLUNGEN_HOECHSTENS = 4;
const ZUSTELL_PAUSE_MS = 1000;

const PROZENT = 100;
export const trifftEin = (prozent, zufall) => zufall * PROZENT < prozent;

export const wartePause = (ms) => new Promise((fertig) => setTimeout(fertig, ms).unref());

export function antworteRoh(antwort, status, inhalt) {
  antwort.writeHead(status, { "content-type": "application/json" });
  antwort.end(inhalt);
}

export const antworteJson = (antwort, status, koerper) => antworteRoh(antwort, status, JSON.stringify(koerper));

export function fangeAntwortAuf() {
  const { promise: beendet, resolve: beende } = Promise.withResolvers();
  const teile = [];
  let kopfzeile = [];
  const write = (teil) => teile.push(Buffer.from(teil));
  const auffang = {
    destroyed: false,
    writeHead: (...angaben) => (kopfzeile = angaben),
    write,
    end(rest = "") {
      write(rest);
      beende();
    },
  };
  const gibWeiter = (antwort) => {
    antwort.writeHead(...kopfzeile);
    antwort.end(Buffer.concat(teile));
  };
  return { auffang, beendet, gibWeiter, status: () => kopfzeile[0] };
}

export function jsonVon(roh) {
  try {
    const wert = JSON.parse(roh || "{}");
    return wert !== null && typeof wert === "object" && !Array.isArray(wert) ? wert : {};
  } catch {
    return {};
  }
}

const UMLEITUNG_AB = 300;
const UMLEITUNG_BIS = 400;

export const hermesAdresse = (umgebung) => (umgebung.HERMES_ADRESSE ?? "").replace(/\/+$/, "");

const KEINE_ANTWORT = "keine";
const fehlerJeAufruf = new Map();

function zaehleFehlerVonHermes(pfadMitAbfrageteil, antwort) {
  const [pfad] = pfadMitAbfrageteil.split("?");
  const schluessel = `${antwort} ${pfad}`;
  const anzahl = (fehlerJeAufruf.get(schluessel)?.anzahl ?? 0) + 1;
  fehlerJeAufruf.set(schluessel, { pfad, antwort, anzahl });
}

export const fehlerVonHermes = () => [...fehlerJeAufruf.values()];

async function frageHermes(adresse, optionen) {
  const antwort = await fetch(adresse, optionen);
  return { status: antwort.status, text: await antwort.text() };
}

export async function sendeAnHermesMitText(hermes, { pfad, kopf = {}, roh, fristMs = HERMES_FRIST_MS }) {
  const anfrage = { method: "POST", headers: kopf, body: roh, redirect: "manual", signal: AbortSignal.timeout(fristMs) };
  const { status, text } = await frageHermes(`${hermes}${pfad}`, anfrage).catch((fehler) => {
    zaehleFehlerVonHermes(pfad, KEINE_ANTWORT);
    throw fehler;
  });
  if (status >= HTTP_FEHLER) zaehleFehlerVonHermes(pfad, status);
  if (status >= UMLEITUNG_AB && status < UMLEITUNG_BIS) throw new Error(`Umleitung von Hermes (${status}) wird nicht verfolgt`);
  return { status, text };
}

export async function sendeAnHermes(hermes, optionen) {
  return (await sendeAnHermesMitText(hermes, optionen)).status;
}

export async function stelleZu(sende, uebrig = ZUSTELLUNGEN_HOECHSTENS) {
  const letzter = uebrig <= 1;
  try {
    const ergebnis = await sende();
    if (ergebnis.status < HTTP_FEHLER || letzter) return ergebnis;
  } catch (fehler) {
    if (letzter) throw fehler;
  }
  await wartePause(ZUSTELL_PAUSE_MS);
  return stelleZu(sende, uebrig - 1);
}

export function pfadMitAbfrage(adresse) {
  const ziel = new URL(adresse);
  if (!ziel.pathname.startsWith("/")) throw new Error("Rueckrufadresse ohne Pfad");
  return `${ziel.pathname}${ziel.search}`;
}

export const HTTP_ZU_VIELE = 429;
export const HOECHSTENS_EINTRAEGE = 1000;
const PLATZ_FUER_LASTLAEUFE = 2;
export const HOECHSTENS_KUNDEN = STUFEN.S3.kunden * PLATZ_FUER_LASTLAEUFE;

const PLATZHALTER = /\{[^/{}]+\}/;
const maskiere = (text) => text.replaceAll(/[.*+?^$()|[\]\\]/g, String.raw`\$&`);

export function musterVon(vorlage) {
  const teile = vorlage.split(new RegExp(`(${PLATZHALTER.source})`));
  return new RegExp(`^${teile.map((teil) => (PLATZHALTER.test(teil) ? "([^/]+)" : maskiere(teil))).join("")}$`);
}

export const weg = (methode, vorlage) => Object.freeze({ methode, vorlage });

export const unbekannterWeg = (methode, pfad) => `${methode} ${pfad} ist kein Weg eines Anbieters, noetig sind methode und pfad ohne Abfrage wie in GET /ersatz/pfade`;

export function findeInRouten(routen) {
  const uebersetzt = routen.map(([eintrag, ziel]) => ({ methode: eintrag.methode, muster: musterVon(eintrag.vorlage), ziel }));
  return (methode, pfad) => {
    const route = uebersetzt.find((kandidat) => kandidat.methode === methode && kandidat.muster.test(pfad));
    return route && { ziel: route.ziel, treffer: route.muster.exec(pfad) };
  };
}

export function passtAufWege(wege) {
  const finde = findeInRouten(wege.map((eintrag) => [eintrag]));
  return (methode, pfad) => Boolean(finde(methode, pfad));
}
