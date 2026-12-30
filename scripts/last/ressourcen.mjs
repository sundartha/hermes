import { cpus } from "node:os";

import { ABLESE_FRIST_MS, bisZum, fasseAblesungenZusammen, istZahl, nichtGemessen } from "./messwert.mjs";
import { sammleDatenbank } from "./ressourcen-datenbank.mjs";
import { sammleDatenbankBeiRender, sammleServerBeiRender } from "./ressourcen-render.mjs";
import { sammleLeitungsplaetze, sammleServer } from "./ressourcen-server.mjs";

export const ERSATZ_STATUS_PFAD = "/status";
const TAKT_MS = 10_000;
const HTTP_OK = 200;
const PROZENT = 100;
const ZEHNTEL = 10;
const ZIFFERN = 3;
const HOECHSTENS_CPU_PROZENT = 80;
const EIGENE_ABFRAGE = 1;
const BYTES_JE_MB = 1_000_000;
const LEER = "–";
const OHNE_MESSWERT = `${LEER} (Hermes hat dafür keinen eigenen Messwert)`;

export const KEIN_VOLLER_TAKT = "kein_voller_takt";
const GRUND = Object.freeze({
  keinTakt: KEIN_VOLLER_TAKT,
  ersatzVeraltet: "ersatz_veraltet",
  ersatzNichtErreichbar: "ersatz_nicht_erreichbar",
  ersatzUnlesbar: "ersatz_status_unlesbar",
  cpuZeitenStehen: "cpu_zeiten_unveraendert",
  ohneVerpassteStarts: "k6_meldet_keine_zahl",
});

const aufZehntel = (wert) => Math.round(wert * ZEHNTEL) / ZEHNTEL;

async function frageErsatz({ abfrage, ersatz }) {
  try {
    const antwort = await abfrage(`${ersatz}${ERSATZ_STATUS_PFAD}`, { redirect: "error", signal: AbortSignal.timeout(ABLESE_FRIST_MS) });
    if (antwort.status !== HTTP_OK) return { grund: `ersatz_status_http_${antwort.status}` };
    const status = await antwort.json().catch(() => undefined);
    return status !== null && typeof status === "object" ? { status } : { grund: GRUND.ersatzUnlesbar };
  } catch {
    return { grund: GRUND.ersatzNichtErreichbar };
  }
}

async function leseErsatz(zugang) {
  const um = Date.now();
  return { um, ...(await frageErsatz(zugang)) };
}

function ersatzCpu(anfang, takte, ende) {
  const lesbare = [anfang, ...takte, ende].filter(({ status }) => status !== undefined);
  const anzahlen = lesbare.map(({ status }) => status.cpuAnzahl).filter(istZahl);
  if (lesbare.length > 0 && anzahlen.length === 0) {
    return { cpuProzent: nichtGemessen(GRUND.ersatzVeraltet), cpuAnzahl: nichtGemessen(GRUND.ersatzVeraltet) };
  }
  const anteile = takte.map(({ status }) => (istZahl(status?.cpuAnzahl) ? status.cpu : undefined));
  return {
    cpuProzent: fasseAblesungenZusammen(anteile, grundDerTakte(takte)),
    cpuAnzahl: anzahlen.length > 0 ? { wert: anzahlen.at(-1) } : nichtGemessen(ende.grund),
  };
}

function grundDerTakte(takte) {
  if (takte.length === 0) return GRUND.keinTakt;
  return takte.findLast(({ grund }) => grund !== undefined)?.grund ?? GRUND.ersatzUnlesbar;
}

function zaehleUnbekannte({ status }) {
  if (!Array.isArray(status?.unbekanntePfade)) return undefined;
  const summe = status.unbekanntePfade.reduce((gesamt, eintrag) => gesamt + eintrag?.anzahl, 0);
  return istZahl(summe) ? summe : undefined;
}

function unbekannteImLauf(anfang, spaetere) {
  const vorher = zaehleUnbekannte(anfang);
  const nachher = spaetere.map(zaehleUnbekannte).findLast(istZahl);
  if (vorher === undefined) return nichtGemessen(anfang.grund ?? GRUND.ersatzUnlesbar);
  if (nachher === undefined) return nichtGemessen(grundDerTakte(spaetere));
  const neuGestartet = nachher < vorher;
  return { wert: neuGestartet ? nachher : nachher - vorher };
}

export function sammleErsatz(zugang) {
  const takte = [];
  let anfang;
  return {
    beginn: () => {
      anfang = leseErsatz(zugang);
    },
    takt: () => {
      takte.push(leseErsatz(zugang));
    },
    ende: async (_ergebnis, endeMs) => {
      const [erste, letzte, ...alleTakte] = await Promise.all([anfang, leseErsatz(zugang), ...takte]);
      const imTakt = bisZum(alleTakte, endeMs);
      const offene = imTakt.map(({ status }) => (istZahl(status?.offeneAnfragen) ? Math.max(0, status.offeneAnfragen - EIGENE_ABFRAGE) : undefined));
      return {
        ...ersatzCpu(erste, imTakt, letzte),
        offeneAnfragen: fasseAblesungenZusammen(offene, grundDerTakte(imTakt)),
        unbekanntePfade: unbekannteImLauf(erste, bisZum([...alleTakte, letzte], endeMs)),
        takteOhneAntwort: { wert: imTakt.filter(({ status }) => status === undefined).length },
      };
    },
  };
}

function cpuZeiten(kerne) {
  const zeiten = kerne().map(({ times }) => times);
  const gesamt = zeiten.flatMap((kern) => Object.values(kern)).reduce((summe, ms) => summe + ms, 0);
  return { gesamt, ruhend: zeiten.reduce((summe, { idle }) => summe + idle, 0) };
}

export function sammleLasttreiber(kerne = cpus) {
  const takte = [];
  let zuletzt;
  return {
    beginn: () => {
      zuletzt = cpuZeiten(kerne);
    },
    takt: () => {
      const jetzt = cpuZeiten(kerne);
      const gesamt = jetzt.gesamt - zuletzt.gesamt;
      const beschaeftigt = gesamt - (jetzt.ruhend - zuletzt.ruhend);
      takte.push({ um: Date.now(), prozent: gesamt > 0 ? aufZehntel((beschaeftigt * PROZENT) / gesamt) : undefined });
      zuletzt = jetzt;
    },
    ende: ({ verpassteStarts }, endeMs) => {
      const anteile = bisZum(takte, endeMs).map(({ prozent }) => prozent);
      return {
        cpuProzent: fasseAblesungenZusammen(anteile, anteile.length === 0 ? GRUND.keinTakt : GRUND.cpuZeitenStehen),
        verpassteStarts: istZahl(verpassteStarts) ? { wert: verpassteStarts } : nichtGemessen(GRUND.ohneVerpassteStarts),
      };
    },
  };
}

export function ungueltigWegen({ ersatz, lasttreiber }) {
  const ueberlastet = [
    ["Ersatz-Server", ersatz.cpuProzent.hoechst],
    ["Lasttreiber", lasttreiber.cpuProzent.hoechst],
  ].filter(([, hoechst]) => hoechst > HOECHSTENS_CPU_PROZENT);
  const verpasst = lasttreiber.verpassteStarts.wert;
  return [
    ...ueberlastet.map(([name, hoechst]) => `${name} mit ${hoechst} % CPU über ${HOECHSTENS_CPU_PROZENT} %`),
    ...(verpasst > 0 ? [`Lasttreiber hat Starts verpasst: ${verpasst}`] : []),
  ];
}

export function gueltigkeit(gruende) {
  return gruende.length === 0 ? { gueltig: true } : { gueltig: false, grund: gruende.join("; ") };
}

export function vereine(...quellen) {
  return {
    beginn: () => quellen.forEach((quelle) => quelle.beginn()),
    takt: () => quellen.forEach((quelle) => quelle.takt()),
    abbruch: () => Promise.all(quellen.map((quelle) => quelle.abbruch?.())),
    ende: async (ergebnis, endeMs) => Object.assign({}, ...(await Promise.all(quellen.map((quelle) => quelle.ende(ergebnis, endeMs))))),
  };
}

export async function messeImTakt(quellen, arbeit, endeDerMessung = () => Number.POSITIVE_INFINITY) {
  const sammler = Object.entries(quellen);
  for (const [, quelle] of sammler) quelle.beginn();
  const takt = setInterval(() => {
    for (const [, quelle] of sammler) quelle.takt();
  }, TAKT_MS);
  const ergebnis = await arbeit()
    .finally(() => clearInterval(takt))
    .catch(async (fehler) => {
      await Promise.all(sammler.map(([, quelle]) => quelle.abbruch?.()));
      throw fehler;
    });
  const endeMs = endeDerMessung(ergebnis);
  const ressourcen = Object.fromEntries(await Promise.all(sammler.map(async ([name, quelle]) => [name, await quelle.ende(ergebnis, endeMs)])));
  return { ergebnis, ressourcen };
}

export function mitRessourcen({ abfrage, ersatz, datenbank, metrik, render, fuehreAus, kerne }) {
  return async (befehl, konfiguration) => {
    const quellen = {
      server: vereine(sammleServerBeiRender(render), sammleServer(metrik)),
      leitungsplaetze: sammleLeitungsplaetze(metrik),
      datenbank: vereine(sammleDatenbankBeiRender(render, datenbank.adresse), sammleDatenbank(datenbank)),
      ersatz: sammleErsatz({ abfrage, ersatz }),
      lasttreiber: sammleLasttreiber(kerne),
    };
    const { ergebnis, ressourcen } = await messeImTakt(quellen, () => fuehreAus(befehl, konfiguration));
    return { ...ergebnis, ...gueltigkeit(ungueltigWegen(ressourcen)), ressourcen };
  };
}

const VERBRAUCH = Object.freeze([
  { text: "CPU", feld: "cpu" },
  { text: "Arbeitsspeicher", feld: "speicher" },
]);

const ZEILEN = Object.freeze([
  {
    name: "Server",
    lies: ({ server }) => server,
    auslastung: [...VERBRAUCH, { text: "Verzögerung der Ereignisschleife (p99)", feld: "eventloopP99Ms", einheit: " ms" }],
    stau: [
      { text: "wartende Datenbankzugriffe", feld: "dbPoolWartend" },
      { text: "Alter des ältesten Auftrags", feld: "warteschlangeAlterS", einheit: " s" },
    ],
    fehler: [
      { text: "versäumte Fristen", feld: "versaeumteFristen" },
      { text: "abgelehnte Anrufe", feld: "abgelehnteAnrufe" },
    ],
  },
  {
    name: "Leitungsplätze",
    lies: ({ leitungsplaetze: { telnyx, elevenlabs } }) => ({
      telnyxBelegt: telnyx.belegt,
      telnyxMoeglich: telnyx.moeglich,
      elevenlabsBelegt: elevenlabs.belegt,
      elevenlabsMoeglich: elevenlabs.moeglich,
    }),
    auslastung: [
      { text: "Telnyx belegt", feld: "telnyxBelegt" },
      { text: "Telnyx möglich", feld: "telnyxMoeglich" },
      { text: "ElevenLabs belegt", feld: "elevenlabsBelegt" },
      { text: "ElevenLabs möglich", feld: "elevenlabsMoeglich" },
    ],
    stau: OHNE_MESSWERT,
    fehler: OHNE_MESSWERT,
  },
  {
    name: "Datenbank",
    lies: ({ datenbank }) => datenbank,
    auslastung: [
      ...VERBRAUCH,
      { text: "offene Verbindungen", feld: "verbindungenOffen" },
      { text: "aktive Verbindungen", feld: "verbindungenAktiv" },
      { text: "Größe", feld: "groesseBytes", einheit: " MB", teiler: BYTES_JE_MB },
    ],
    stau: [
      { text: "auf Sperren wartende Verbindungen", feld: "verbindungenWartend" },
      { text: "längste Transaktion", feld: "laengsteTransaktionS", einheit: " s" },
      { text: "tote Zeilen", feld: "toteZeilen" },
    ],
    fehler: [
      { text: "abgebrochene Transaktionen", feld: "abgebrocheneTransaktionen" },
      { text: "Deadlocks", feld: "deadlocks" },
      { text: "gescheiterte Ablesungen", feld: "gescheiterteAblesungen" },
    ],
  },
  {
    name: "Ersatz-Server",
    lies: ({ ersatz }) => ersatz,
    auslastung: [{ text: "CPU", feld: "cpuProzent", einheit: " %" }],
    stau: [{ text: "offene Anfragen", feld: "offeneAnfragen" }],
    fehler: [{ text: "Anfragen an unbekannte Pfade", feld: "unbekanntePfade" }],
  },
  {
    name: "Lasttreiber",
    lies: ({ lasttreiber }) => lasttreiber,
    auslastung: [{ text: "CPU", feld: "cpuProzent", einheit: " %" }],
    stau: [{ text: "verpasste Starts", feld: "verpassteStarts" }],
    fehler: LEER,
  },
]);

function spanneText({ hoechst, durchschnitt }, text) {
  return durchschnitt === undefined ? `höchstens ${text(hoechst)}` : `höchstens ${text(hoechst)}, im Durchschnitt ${text(durchschnitt)}`;
}

function verbrauchText(wert) {
  if (wert.hoechstProzent === undefined) return spanneText(wert, (zahl) => `${Number(zahl.toPrecision(ZIFFERN))} ${wert.einheit}`.trim());
  return spanneText({ hoechst: wert.hoechstProzent, durchschnitt: wert.durchschnittProzent }, (zahl) => `${aufZehntel(zahl)} %`);
}

function wertText(wert, { einheit = "", teiler = 1 }) {
  if (wert.nichtGemessen !== undefined) return `nicht gemessen (${wert.nichtGemessen})`;
  if (wert.wert !== undefined) return `${wert.wert}${einheit}`;
  if (wert.einheit !== undefined || wert.hoechstProzent !== undefined) return verbrauchText(wert);
  return spanneText(wert, (zahl) => `${aufZehntel(zahl / teiler)}${einheit}`);
}

function zelle(werte, angaben) {
  return typeof angaben === "string" ? angaben : angaben.map((angabe) => `${angabe.text}: ${wertText(werte[angabe.feld], angabe)}`).join("; ");
}

export function ressourcenTabelle(ressourcen) {
  const reihen = ZEILEN.map(({ name, lies, auslastung, stau, fehler }) => [name, ...[auslastung, stau, fehler].map((angaben) => zelle(lies(ressourcen), angaben))]);
  return ["| Ressource | Auslastung | Stau | Fehler |", "|---|---|---|---|", ...reihen.map((reihe) => `| ${reihe.join(" | ")} |`)].join("\n");
}
