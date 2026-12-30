import { renderZugang } from "../../tools/deploy-weg/netz.mjs";
import { SKALIERUNG } from "./arten.mjs";
import { aufZehntel, istZahl } from "./messwert.mjs";
import { MAX_FEHLERQUOTE_PROZENT } from "./schwellen.mjs";
import { gueltigkeitAllerStufen, messeStufe, mitFortlaufendemBestand } from "./stress.mjs";
import { fuehreRenderSchritt, laufendeInstanzen } from "./wechsel.mjs";
import { STAGING_DIENST } from "./ziel.mjs";

const TAKT_MS = 5000;
const NICHT_GEMESSEN = "nicht gemessen";
const { serverMindestens, serverHoechstens, zielCpuProzent, raten, stufenHoechstens, datenbankCpuVollAbProzent } = SKALIERUNG;
const AUFTRAG = Object.freeze({
  enabled: true,
  min: serverMindestens,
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

async function beobachteServer({ render, uhr }, arbeit) {
  const verlauf = [];
  const lies = async () => {
    const anzahl = await laufendeInstanzen(render).then(({ length }) => length, () => verlauf.at(-1));
    if (anzahl !== verlauf.at(-1)) verlauf.push(anzahl);
  };
  await lies();
  let laeuft = true;
  const beobachte = async () => {
    while (laeuft) {
      await uhr.warten(TAKT_MS);
      await lies();
    }
  };
  const last = arbeit(verlauf).finally(() => {
    laeuft = false;
  });
  const [stufen] = await Promise.all([last, beobachte()]);
  return { stufen, server: verlauf };
}

async function steigere(umgebung, verlauf) {
  const stufen = [];
  let rate = raten[0];
  while (rate !== undefined) {
    const ab = Math.max(0, verlauf.length - 1);
    const { ergebnis, punkt } = await messeStufe({ ...umgebung, rate, nummer: stufen.length });
    const { datenbank } = punkt.ressourcen;
    const stufe = {
      ergebnis,
      punkt: { ...punkt, server: verlauf.slice(ab) },
      verloreneAnrufe: summeWennGemessen([ergebnis.verloreneAnrufe, ergebnis.unklareAnrufstarts]),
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

function gruendeDerServer(server) {
  if (server.length === 0) return [`Zahl der Server ${NICHT_GEMESSEN}`];
  return Math.max(...server) > serverMindestens ? [] : ["Staging ist nicht gewachsen"];
}

function gruendeDerAnrufe(stufen) {
  const verloren = summe(stufen.flatMap(({ ergebnis }) => [ergebnis.verloreneAnrufe, ergebnis.unklareAnrufstarts]));
  return [
    ...(verloren > 0 ? [`Verlorene Anrufe: ${verloren}`] : []),
    ...(stufen.some(({ verloreneAnrufe }) => verloreneAnrufe === undefined) ? [`Verlorene Anrufe ${NICHT_GEMESSEN}`] : []),
  ];
}

function gruendeDerFehlerquote(stufen) {
  return stufen.flatMap(({ ergebnis: { fehlerquoteProzent }, punkt: { anrufeJeMinute } }, stelle) => {
    if (fehlerquoteProzent < MAX_FEHLERQUOTE_PROZENT) return [];
    const wert = istZahl(fehlerquoteProzent) ? `${fehlerquoteProzent} %, erlaubt sind unter ${MAX_FEHLERQUOTE_PROZENT} %` : NICHT_GEMESSEN;
    return [`Fehlerquote in Stufe ${stelle + 1} (${anrufeJeMinute} Anrufe je Minute): ${wert}`];
  });
}

function langsamsteMessungJeRoute(stufen) {
  const jeRoute = new Map();
  for (const route of stufen.flatMap(({ ergebnis }) => ergebnis.routen ?? [])) {
    const bisher = jeRoute.get(route.name);
    if (bisher === undefined || !(route.istMs <= bisher.istMs)) jeRoute.set(route.name, route);
  }
  return [...jeRoute.values()];
}

export async function laufeSkalieren({ render, uhr, ...optionen }) {
  const dienst = renderZugang({ ...render, serviceId: STAGING_DIENST });
  await fuehreRenderSchritt({ text: "automatisches Skalieren einschalten", aendere: () => dienst.skalierungSetzen(AUFTRAG) });
  const umgebung = { ...optionen, fuehreAus: mitFortlaufendemBestand(optionen.fuehreAus) };
  const { stufen, server } = await beobachteServer({ render, uhr }, (verlauf) => steigere(umgebung, verlauf));
  const gruende = [...gruendeDerServer(server), ...gruendeDerAnrufe(stufen), ...gruendeDerFehlerquote(stufen)];
  const letzte = stufen.at(-1);
  return {
    ergebnis: {
      ...letzte.ergebnis,
      ...gueltigkeitAllerStufen(stufen),
      fehlerquoteProzent: hoechsterWennGemessen(stufen.map(({ ergebnis }) => ergebnis.fehlerquoteProzent)),
      verloreneAnrufe: summeWennGemessen(stufen.map(({ verloreneAnrufe }) => verloreneAnrufe)),
      unklareAnrufstarts: summeWennGemessen(stufen.map(({ ergebnis }) => ergebnis.unklareAnrufstarts)),
      abgelehnt: summeWennGemessen(stufen.map(({ ergebnis }) => ergebnis.abgelehnt)),
      routen: langsamsteMessungJeRoute(stufen),
      server,
      stufen: stufen.map(({ punkt }) => punkt),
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

export function fasseSkalierenZusammen({ ergebnis, urteil }) {
  const { server, stufen, verloreneAnrufe, unklareAnrufstarts, abgelehnt, routen } = ergebnis;
  return [
    urteil.gruen ? "Urteil: grün" : `Urteil: rot (${urteil.gruende.join("; ")})`,
    `Server im Lauf: ${server.length === 0 ? NICHT_GEMESSEN : server.join(", ")}`,
    `Stufen in Anrufen je Minute: ${stufen.map(({ anrufeJeMinute }) => anrufeJeMinute).join(", ")}`,
    `Verlorene Anrufe: ${verloreneAnrufe ?? NICHT_GEMESSEN}, davon Anrufversuche mit unklarem Ausgang: ${unklareAnrufstarts ?? NICHT_GEMESSEN}`,
    `Absagen, weil alles belegt war: ${abgelehnt ?? NICHT_GEMESSEN}`,
    beschreibeLangsameRouten(routen),
  ].join("\n\n");
}
