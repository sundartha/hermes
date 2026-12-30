import { renderZugang } from "../../tools/deploy-weg/netz.mjs";
import { SCHRUMPFEN, SKALIERUNG } from "./arten.mjs";
import { beschreibeFehlerAnAnbieter, gruendeDerFehlerAnAnbieter, leseFehlerVonHermes, neueFehlerVonHermes } from "./fehler-an-anbieter.mjs";
import { aufZehntel, istZahl } from "./messwert.mjs";
import { gueltigkeit } from "./ressourcen.mjs";
import { MAX_FEHLERQUOTE_PROZENT } from "./schwellen.mjs";
import { ABSCHALTFRIST_LASTMODUS_MS } from "./soll.mjs";
import { gueltigkeitAllerStufen, messeStufe, mitFortlaufendemBestand } from "./stress.mjs";
import { fuehreRenderSchritt, laufendeInstanzen, leseBeendet } from "./wechsel.mjs";
import { LastlaufAbbruch, STAGING_DIENST } from "./ziel.mjs";

const TAKT_MS = 5000;
const LOG_VORLAUF_MS = ABSCHALTFRIST_LASTMODUS_MS + TAKT_MS;
const NICHT_GEMESSEN = "nicht gemessen";
const { serverMindestens, serverHoechstens, zielCpuProzent, raten, stufenHoechstens, datenbankCpuVollAbProzent } = SKALIERUNG;
const auftragMit = (min) => ({
  enabled: true,
  min,
  max: serverHoechstens,
  criteria: { cpu: { enabled: true, percentage: zielCpuProzent }, memory: { enabled: false, percentage: zielCpuProzent } },
});

const summe = (werte) => werte.reduce((gesamt, wert) => gesamt + (wert ?? 0), 0);
const summeWennGemessen = (werte) => (werte.every(istZahl) ? summe(werte) : undefined);
const hoechsterWennGemessen = (werte) => (werte.every(istZahl) ? Math.max(...werte) : undefined);

function reichtNichtWeiter(server, datenbankCpuProzent) {
  const durchgehend = (anzahl) => server.every((einer) => einer === anzahl);
  if (durchgehend(serverHoechstens)) return true;
  const datenbankHatLuft = datenbankCpuProzent < datenbankCpuVollAbProzent;
  return durchgehend(serverHoechstens - 1) && !datenbankHatLuft;
}

export function naechsteStufe({ rate, nummer, server, datenbankCpuProzent, verloreneAnrufe }) {
  if (verloreneAnrufe !== 0 || server.length === 0 || nummer >= stufenHoechstens) return undefined;
  if (server.at(-1) > server[0]) return rate;
  if (reichtNichtWeiter(server, datenbankCpuProzent)) return undefined;
  return raten[raten.indexOf(rate) + 1];
}

export function gleichzeitigeKunden({ ELEVENLABS_PLAETZE, ELEVENLABS_PLAETZE_RESERVE, TELNYX_PLAETZE, TELNYX_PLAETZE_RESERVE }) {
  const freieLeitungen = Math.min(ELEVENLABS_PLAETZE - ELEVENLABS_PLAETZE_RESERVE, TELNYX_PLAETZE - TELNYX_PLAETZE_RESERVE);
  return freieLeitungen + SCHRUMPFEN.wartendeKunden;
}

function baueBeobachtung() {
  const verlauf = [];
  let laufende = [];
  let gesehen = new Set();
  let imTakt = async () => {};
  return {
    verlauf,
    merke: (instanzen) => {
      laufende = instanzen;
      laufende.forEach((instanz) => gesehen.add(instanz));
      if (laufende.length !== verlauf.at(-1)) verlauf.push(laufende.length);
    },
    beginnePhase: () => {
      gesehen = new Set(laufende);
    },
    verschwundene: () => [...gesehen].filter((instanz) => !laufende.includes(instanz)),
    setzeAufgabeImTakt: (aufgabe) => {
      imTakt = aufgabe;
    },
    erledigeAufgabe: () => imTakt(),
  };
}

async function beobachteServer({ render, uhr }, arbeit) {
  const beobachtung = baueBeobachtung();
  const lies = async () => {
    const laufende = await laufendeInstanzen(render).catch(() => undefined);
    if (laufende !== undefined) beobachtung.merke(laufende);
  };
  await lies();
  let laeuft = true;
  const beobachte = async () => {
    while (laeuft) {
      await uhr.warten(TAKT_MS);
      await lies();
      await beobachtung.erledigeAufgabe();
    }
  };
  const last = arbeit(beobachtung).finally(() => {
    laeuft = false;
  });
  const [phasen] = await Promise.all([last, beobachte()]);
  return { ...phasen, server: beobachtung.verlauf };
}

const verlorenIn = ({ verloreneAnrufe, unklareAnrufstarts }) => summeWennGemessen([verloreneAnrufe, unklareAnrufstarts]);

async function steigere(umgebung, { verlauf }) {
  const stufen = [];
  let rate = raten[0];
  while (rate !== undefined) {
    const ab = Math.max(0, verlauf.length - 1);
    const { ergebnis, punkt } = await messeStufe({ ...umgebung, rate, nummer: stufen.length });
    const { datenbank } = punkt.ressourcen;
    const stufe = {
      ergebnis,
      punkt: { ...punkt, server: verlauf.slice(ab) },
      name: `Stufe ${stufen.length + 1} (${rate} Anrufe je Minute)`,
      verloreneAnrufe: verlorenIn(ergebnis),
    };
    stufen.push(stufe);
    rate = naechsteStufe({
      rate,
      nummer: stufen.length,
      server: stufe.punkt.server,
      datenbankCpuProzent: datenbank.cpu.durchschnittProzent,
      verloreneAnrufe: stufe.verloreneAnrufe,
    });
  }
  return stufen;
}

const istGewachsen = (server) => Math.max(...server) > serverMindestens;

function gruendeDerServer(server) {
  if (server.length === 0) return [`Zahl der Server ${NICHT_GEMESSEN}`];
  return istGewachsen(server) ? [] : ["Staging ist nicht gewachsen"];
}

function gruendeDerUebergabe(beendet, wartende) {
  const ohneZeitpunkt = beendet.filter(({ um }) => um === undefined).map(({ instanz }) => instanz);
  if (ohneZeitpunkt.length > 0) return [`Zeitpunkt des Beendens fehlt im Log von Render: ${ohneZeitpunkt.join(", ")}`];
  const einerWartete = beendet.some(({ um }) => wartende.some(({ von, bis }) => von <= um && um <= bis));
  return einerWartete ? [] : ["Beim Beenden keines Servers wartete ein Anruf auf eine Leitung, die Übergabe ist damit nicht geprüft"];
}

export function gruendeDesSchrumpfens({ server, serverCpuProzent, beendet, wartende }) {
  const amEnde = server.at(-1);
  const cpu = istZahl(serverCpuProzent) ? `${aufZehntel(serverCpuProzent)} %` : NICHT_GEMESSEN;
  return [
    ...(amEnde > serverMindestens ? [`Staging ist nicht auf zwei Server zurückgegangen, es laufen noch ${amEnde} (CPU der Server in der Schrumpfphase im Durchschnitt: ${cpu})`] : []),
    ...gruendeDerUebergabe(beendet, wartende),
  ];
}

async function setzeMindestens(dienst, { text, min }) {
  try {
    await fuehreRenderSchritt({ text, aendere: () => dienst.skalierungSetzen(auftragMit(min)) });
    return [];
  } catch (fehler) {
    if (!(fehler instanceof LastlaufAbbruch)) throw fehler;
    return [fehler.text];
  }
}

function erlaubeVerkleinernNach({ dienst, uhr }, gruende) {
  const faelligUm = uhr.jetzt() + SCHRUMPFEN.verkleinernNachMs;
  let erledigt = false;
  return async () => {
    if (erledigt || uhr.jetzt() < faelligUm) return;
    erledigt = true;
    gruende.push(...(await setzeMindestens(dienst, { text: "Verkleinern auf zwei Server erlauben", min: serverMindestens })));
  };
}

async function schrumpfe({ dienst, render, uhr, grenzwerte, fuehreAus, k6Befehl, konfiguration, jetztMs }, beobachtung) {
  const { verlauf } = beobachtung;
  const ab = verlauf.length - 1;
  const beginnMs = uhr.jetzt();
  beobachtung.beginnePhase();
  const gruende = await setzeMindestens(dienst, { text: "Zahl der Server festhalten", min: Math.max(serverMindestens, verlauf.at(-1)) });
  beobachtung.setzeAufgabeImTakt(erlaubeVerkleinernNach({ dienst, uhr }, gruende));
  const kunden = gleichzeitigeKunden(grenzwerte);
  const ergebnis = await fuehreAus(k6Befehl, { ...konfiguration, ...SCHRUMPFEN.anrufProfil, gleichzeitigeKunden: kunden, aufrufkennung: `${jetztMs()}-schrumpfen` });
  const server = verlauf.slice(ab);
  const beendet = await leseBeendet({ render, uhr }, beobachtung.verschwundene(), beginnMs - LOG_VORLAUF_MS);
  const { ressourcen, wartendeAnrufe, kundenwege, fehlerquoteProzent } = ergebnis;
  gruende.push(...gruendeDesSchrumpfens({ server, serverCpuProzent: ressourcen.server.cpu.durchschnittProzent, beendet, wartende: wartendeAnrufe }));
  return {
    ergebnis,
    name: "Schrumpfphase",
    verloreneAnrufe: verlorenIn(ergebnis),
    gruende,
    punkt: { gleichzeitigeKunden: kunden, kundenwege, fehlerquoteProzent, server, beendet, wartendeAnrufe, ressourcen },
  };
}

async function wachseUndSchrumpfe(umgebung, beobachtung) {
  const stufen = await steigere(umgebung, beobachtung);
  return { stufen, schrumpfung: istGewachsen(beobachtung.verlauf) ? await schrumpfe(umgebung, beobachtung) : undefined };
}

function gruendeDerAnrufe(messungen) {
  const verloren = summe(messungen.flatMap(({ ergebnis }) => [ergebnis.verloreneAnrufe, ergebnis.unklareAnrufstarts]));
  return [
    ...(verloren > 0 ? [`Verlorene Anrufe: ${verloren}`] : []),
    ...(messungen.some(({ verloreneAnrufe }) => verloreneAnrufe === undefined) ? [`Verlorene Anrufe ${NICHT_GEMESSEN}`] : []),
  ];
}

function gruendeDerFehlerquote(messungen) {
  return messungen.flatMap(({ ergebnis: { fehlerquoteProzent }, name }) => {
    if (fehlerquoteProzent < MAX_FEHLERQUOTE_PROZENT) return [];
    const wert = istZahl(fehlerquoteProzent) ? `${fehlerquoteProzent} %, erlaubt sind unter ${MAX_FEHLERQUOTE_PROZENT} %` : NICHT_GEMESSEN;
    return [`Fehlerquote in ${name}: ${wert}`];
  });
}

function gueltigkeitDesLaufs(stufen, schrumpfung) {
  const gruende = [gueltigkeitAllerStufen(stufen).grund, schrumpfung?.ergebnis.grund && `${schrumpfung.name}: ${schrumpfung.ergebnis.grund}`];
  return gueltigkeit(gruende.filter((grund) => grund !== undefined));
}

function langsamsteMessungJeRoute(messungen) {
  const jeRoute = new Map();
  for (const route of messungen.flatMap(({ ergebnis }) => ergebnis.routen ?? [])) {
    const bisher = jeRoute.get(route.name);
    if (bisher === undefined || !(route.istMs <= bisher.istMs)) jeRoute.set(route.name, route);
  }
  return [...jeRoute.values()];
}

export async function laufeSkalieren({ abfrage, ersatz, render, uhr, ...optionen }) {
  const dienst = renderZugang({ ...render, serviceId: STAGING_DIENST });
  await fuehreRenderSchritt({ text: "automatisches Skalieren einschalten", aendere: () => dienst.skalierungSetzen(auftragMit(serverMindestens)) });
  const umgebung = { ...optionen, dienst, render, uhr, fuehreAus: mitFortlaufendemBestand(optionen.fuehreAus) };
  const ersatzServer = { abfrage, ersatz, uhr };
  const fehlerVorher = await leseFehlerVonHermes(ersatzServer);
  const { stufen, schrumpfung, server } = await beobachteServer({ render, uhr }, (beobachtung) => wachseUndSchrumpfe(umgebung, beobachtung));
  const fehlerAnAnbieter = neueFehlerVonHermes(fehlerVorher, await leseFehlerVonHermes(ersatzServer));
  const messungen = schrumpfung === undefined ? stufen : [...stufen, schrumpfung];
  const gruende = [
    ...gruendeDerServer(server),
    ...(schrumpfung?.gruende ?? []),
    ...gruendeDerAnrufe(messungen),
    ...gruendeDerFehlerquote(messungen),
    ...gruendeDerFehlerAnAnbieter(fehlerAnAnbieter),
  ];
  const letzte = stufen.at(-1);
  return {
    ergebnis: {
      ...letzte.ergebnis,
      ...gueltigkeitDesLaufs(stufen, schrumpfung),
      fehlerquoteProzent: hoechsterWennGemessen(messungen.map(({ ergebnis }) => ergebnis.fehlerquoteProzent)),
      verloreneAnrufe: summeWennGemessen(messungen.map(({ verloreneAnrufe }) => verloreneAnrufe)),
      unklareAnrufstarts: summeWennGemessen(messungen.map(({ ergebnis }) => ergebnis.unklareAnrufstarts)),
      abgelehnt: summeWennGemessen(messungen.map(({ ergebnis }) => ergebnis.abgelehnt)),
      antworten503: summeWennGemessen(messungen.map(({ ergebnis }) => ergebnis.antworten503)),
      fehlerAnAnbieter,
      routen: langsamsteMessungJeRoute(messungen),
      server,
      stufen: stufen.map(({ punkt }) => punkt),
      schrumpfen: schrumpfung?.punkt,
    },
    urteil: { gruen: gruende.length === 0, gruende },
    letzteStufe: letzte.punkt,
  };
}

function beschreibeLangsameRouten(routen) {
  const langsame = routen.filter(({ istMs, budgetMs }) => budgetMs !== null && istMs > budgetMs);
  if (langsame.length === 0) return "Routen über ihrem Zeitbudget: keine";
  const texte = langsame.map(({ name, istMs, budgetMs }) => `\`${name}\` ${aufZehntel(istMs)} statt höchstens ${budgetMs} ms`);
  return `Routen über ihrem Zeitbudget (macht den Lauf nicht rot): ${texte.join(", ")}`;
}

function beschreibeSchrumpfen(schrumpfen) {
  if (schrumpfen === undefined) return "Schrumpfphase: entfallen, weil Staging nicht gewachsen ist";
  const { gleichzeitigeKunden: kunden, wartendeAnrufe, beendet } = schrumpfen;
  return `Schrumpfphase: ${kunden} Kunden gleichzeitig, ${wartendeAnrufe.length} Anrufe warteten auf eine Leitung, beendete Server: ${beendet.length}`;
}

export function fasseSkalierenZusammen({ ergebnis, urteil }) {
  const { server, stufen, schrumpfen, verloreneAnrufe, unklareAnrufstarts, abgelehnt, antworten503, fehlerAnAnbieter, routen } = ergebnis;
  return [
    urteil.gruen ? "Urteil: grün" : `Urteil: rot (${urteil.gruende.join("; ")})`,
    `Server im Lauf: ${server.length === 0 ? NICHT_GEMESSEN : server.join(", ")}`,
    `Stufen in Anrufen je Minute: ${stufen.map(({ anrufeJeMinute }) => anrufeJeMinute).join(", ")}`,
    beschreibeSchrumpfen(schrumpfen),
    `Verlorene Anrufe: ${verloreneAnrufe ?? NICHT_GEMESSEN}, davon Anrufversuche mit unklarem Ausgang: ${unklareAnrufstarts ?? NICHT_GEMESSEN}`,
    ...beschreibeFehlerAnAnbieter(fehlerAnAnbieter),
    `503-Antworten an Kunden: ${antworten503 ?? NICHT_GEMESSEN}`,
    `Absagen, weil alles belegt war: ${abgelehnt ?? NICHT_GEMESSEN}`,
    beschreibeLangsameRouten(routen),
  ].join("\n\n");
}
