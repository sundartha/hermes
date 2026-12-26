import { cpus } from "node:os";

export const ERSATZ_STATUS_PFAD = "/status";
const TAKT_MS = 10_000;
const FRIST_MS = 5000;
const HTTP_OK = 200;
const PROZENT = 100;
const ZEHNTEL = 10;
const HOECHSTENS_CPU_PROZENT = 80;
const EIGENE_ABFRAGE = 1;
const LEER = "–";

const GRUND = Object.freeze({
  keinTakt: "kein_voller_takt",
  ersatzVeraltet: "ersatz_veraltet",
  ersatzNichtErreichbar: "ersatz_nicht_erreichbar",
  ersatzUnlesbar: "ersatz_status_unlesbar",
  cpuZeitenStehen: "cpu_zeiten_unveraendert",
  ohneVerpassteStarts: "k6_meldet_keine_zahl",
});

const nichtGemessen = (grund) => ({ nichtGemessen: grund });
const istZahl = (wert) => Number.isFinite(wert);
const aufZehntel = (wert) => Math.round(wert * ZEHNTEL) / ZEHNTEL;

function fasseTakteZusammen(werte, grund) {
  const zahlen = werte.filter(istZahl);
  if (zahlen.length === 0) return nichtGemessen(grund);
  const summe = zahlen.reduce((gesamt, wert) => gesamt + wert, 0);
  return { durchschnitt: summe / zahlen.length, hoechst: Math.max(...zahlen), messungen: zahlen.length };
}

async function leseErsatz({ abfrage, ersatz }) {
  try {
    const antwort = await abfrage(`${ersatz}${ERSATZ_STATUS_PFAD}`, { redirect: "error", signal: AbortSignal.timeout(FRIST_MS) });
    if (antwort.status !== HTTP_OK) return { grund: `ersatz_status_http_${antwort.status}` };
    const status = await antwort.json().catch(() => undefined);
    return status !== null && typeof status === "object" ? { status } : { grund: GRUND.ersatzUnlesbar };
  } catch {
    return { grund: GRUND.ersatzNichtErreichbar };
  }
}

function ersatzCpu(anfang, takte, ende) {
  const lesbare = [anfang, ...takte, ende].filter(({ status }) => status !== undefined);
  const anzahlen = lesbare.map(({ status }) => status.cpuAnzahl).filter(istZahl);
  if (lesbare.length > 0 && anzahlen.length === 0) {
    return { cpuProzent: nichtGemessen(GRUND.ersatzVeraltet), cpuAnzahl: nichtGemessen(GRUND.ersatzVeraltet) };
  }
  const anteile = takte.map(({ status }) => (istZahl(status?.cpuAnzahl) ? status.cpu : undefined));
  return {
    cpuProzent: fasseTakteZusammen(anteile, grundDerTakte(takte)),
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

function unbekannteImLauf(anfang, takte, ende) {
  const vorher = zaehleUnbekannte(anfang);
  const nachher = [...takte, ende].map(zaehleUnbekannte).findLast(istZahl);
  if (vorher === undefined) return nichtGemessen(anfang.grund ?? GRUND.ersatzUnlesbar);
  if (nachher === undefined) return nichtGemessen(ende.grund ?? GRUND.ersatzUnlesbar);
  const neuGestartet = nachher < vorher;
  return { wert: neuGestartet ? nachher : nachher - vorher };
}

function sammleErsatz(zugang) {
  const takte = [];
  let anfang;
  return {
    beginn: () => {
      anfang = leseErsatz(zugang);
    },
    takt: () => {
      takte.push(leseErsatz(zugang));
    },
    ende: async () => {
      const [erste, letzte, ...imTakt] = await Promise.all([anfang, leseErsatz(zugang), ...takte]);
      const offene = imTakt.map(({ status }) => (istZahl(status?.offeneAnfragen) ? Math.max(0, status.offeneAnfragen - EIGENE_ABFRAGE) : undefined));
      return {
        ...ersatzCpu(erste, imTakt, letzte),
        offeneAnfragen: fasseTakteZusammen(offene, grundDerTakte(imTakt)),
        unbekanntePfade: unbekannteImLauf(erste, imTakt, letzte),
      };
    },
  };
}

function cpuZeiten(kerne) {
  const zeiten = kerne().map(({ times }) => times);
  const gesamt = zeiten.flatMap((kern) => Object.values(kern)).reduce((summe, ms) => summe + ms, 0);
  return { gesamt, ruhend: zeiten.reduce((summe, { idle }) => summe + idle, 0) };
}

function sammleLasttreiber(kerne) {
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
      takte.push(gesamt > 0 ? aufZehntel((beschaeftigt * PROZENT) / gesamt) : undefined);
      zuletzt = jetzt;
    },
    ende: ({ verpassteStarts }) => ({
      cpuProzent: fasseTakteZusammen(takte, takte.length === 0 ? GRUND.keinTakt : GRUND.cpuZeitenStehen),
      verpassteStarts: istZahl(verpassteStarts) ? { wert: verpassteStarts } : nichtGemessen(GRUND.ohneVerpassteStarts),
    }),
  };
}

function ungueltigWegen({ ersatz, lasttreiber }) {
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

export function mitRessourcen({ abfrage, ersatz, fuehreAus, kerne = cpus }) {
  return async (befehl, konfiguration) => {
    const sammler = Object.entries({ ersatz: sammleErsatz({ abfrage, ersatz }), lasttreiber: sammleLasttreiber(kerne) });
    for (const [, quelle] of sammler) quelle.beginn();
    const takt = setInterval(() => {
      for (const [, quelle] of sammler) quelle.takt();
    }, TAKT_MS);
    const ergebnis = await fuehreAus(befehl, konfiguration).finally(() => clearInterval(takt));
    const ressourcen = Object.fromEntries(await Promise.all(sammler.map(async ([name, quelle]) => [name, await quelle.ende(ergebnis)])));
    return { ...ergebnis, ...gueltigkeit(ungueltigWegen(ressourcen)), ressourcen };
  };
}

const ZEILEN = Object.freeze([
  {
    name: "Ersatz-Server",
    teil: "ersatz",
    auslastung: { text: "CPU", feld: "cpuProzent", einheit: " %" },
    stau: { text: "offene Anfragen", feld: "offeneAnfragen", einheit: "" },
    fehler: { text: "Anfragen an unbekannte Pfade", feld: "unbekanntePfade", einheit: "" },
  },
  {
    name: "Lasttreiber",
    teil: "lasttreiber",
    auslastung: { text: "CPU", feld: "cpuProzent", einheit: " %" },
    stau: { text: "verpasste Starts", feld: "verpassteStarts", einheit: "" },
  },
]);

function wertText(wert, einheit) {
  if (wert.nichtGemessen !== undefined) return `nicht gemessen (${wert.nichtGemessen})`;
  if (wert.wert !== undefined) return `${wert.wert}${einheit}`;
  return `höchstens ${aufZehntel(wert.hoechst)}${einheit}, im Durchschnitt ${aufZehntel(wert.durchschnitt)}${einheit}`;
}

function zelle(werte, angabe) {
  return angabe === undefined ? LEER : `${angabe.text}: ${wertText(werte[angabe.feld], angabe.einheit)}`;
}

export function ressourcenTabelle(ressourcen) {
  const reihen = ZEILEN.map(({ name, teil, auslastung, stau, fehler }) => [name, ...[auslastung, stau, fehler].map((angabe) => zelle(ressourcen[teil], angabe))]);
  return ["| Ressource | Auslastung | Stau | Fehler |", "|---|---|---|---|", ...reihen.map((reihe) => `| ${reihe.join(" | ")} |`)].join("\n");
}
