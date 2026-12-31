import { SCHRUMPFEN, SKALIERUNG } from "./arten.mjs";
import { beschreibeFehlerAnAnbieter } from "./fehler-an-anbieter.mjs";
import { alsText, tabelle } from "./markdown.mjs";
import { aufZehntel, istZahl } from "./messwert.mjs";
import { groesseAusPlan } from "./produktionsgroesse.mjs";

const NICHT_GEMESSEN = "nicht gemessen";
const MS_JE_SEKUNDE = 1000;
const SPALTEN = ["Phase", "Anrufe je Minute", "Server", "CPU der Server", "CPU der Datenbank", "Verbindungen der Datenbank"];
const PRODUKTION_IM_ANSTURM = "Die Produktion hatte 1 CPU (Ansturm im Lauf 52733472583)";
const SCHRUMPFPHASE_MIN = Number.parseInt(SCHRUMPFEN.anlaufDauer, 10) + Number.parseInt(SCHRUMPFEN.dauer, 10);
const { serverHoechstens, datenbankCpuVollAbProzent } = SKALIERUNG;

const prozent = (wert) => (istZahl(wert) ? `${aufZehntel(wert)} %` : NICHT_GEMESSEN);
const zahl = (wert) => (istZahl(wert) ? String(aufZehntel(wert)) : NICHT_GEMESSEN);
const liste = (werte) => (werte.length === 0 ? NICHT_GEMESSEN : werte.join(", "));

export function zeitBisZumErstenAufruf(neueServer) {
  if (neueServer.length === 0) return "kein neuer Server";
  const stumme = neueServer.filter(({ ersteAntwort }) => ersteAntwort === undefined).map(({ instanz }) => instanz);
  const zeitenMs = neueServer.filter(({ ersteAntwort }) => ersteAntwort !== undefined).map(({ gestartet, ersteAntwort }) => ersteAntwort - gestartet);
  const durchschnittMs = zeitenMs.reduce((summe, ms) => summe + ms, 0) / zeitenMs.length;
  const zeit = istZahl(durchschnittMs) ? `${aufZehntel(durchschnittMs / MS_JE_SEKUNDE)} s` : NICHT_GEMESSEN;
  return stumme.length === 0 ? zeit : `${zeit} (nie geantwortet: ${stumme.join(", ")})`;
}

function cpuJeServerzahl(stufen) {
  const ohneWechsel = stufen.filter(({ server }) => server.length === 1);
  const jeAnzahl = Map.groupBy(ohneWechsel, ({ server }) => server[0]);
  return new Map([...jeAnzahl].map(([anzahl, gleiche]) => [anzahl, gleiche.map(({ datenbankCpuProzent }) => datenbankCpuProzent)]));
}

export function hoechsteServerzahlMitLuft(stufen) {
  const cpu = cpuJeServerzahl(stufen);
  const istVoll = (anzahl) => (cpu.get(anzahl) ?? []).some((wert) => wert >= datenbankCpuVollAbProzent);
  const hatLuft = (anzahl) => cpu.get(anzahl).every((wert) => wert < datenbankCpuVollAbProzent);
  const beschreibeVoll = (anzahl) => `bei ${anzahl} Servern erreicht die Datenbank ${prozent(Math.max(...cpu.get(anzahl).filter(istZahl)))}`;
  const gemessene = [...cpu.keys()].sort((eine, andere) => eine - andere);
  const hoechste = gemessene.findLast(hatLuft);
  if (hoechste === undefined) {
    const ersteVolle = gemessene.find(istVoll);
    return ersteVolle === undefined ? NICHT_GEMESSEN : `keine (${beschreibeVoll(ersteVolle)})`;
  }
  if (hoechste >= serverHoechstens) return String(hoechste);
  const naechste = hoechste + 1;
  return `${hoechste} (${istVoll(naechste) ? beschreibeVoll(naechste) : `${naechste} Server ${NICHT_GEMESSEN}`})`;
}

function mitDatenbankCpu({ server, ressourcen: { datenbank } }) {
  return { server, datenbankCpuProzent: datenbank.cpu.durchschnittProzent };
}

function cpuDesPlans(plan) {
  try {
    return `${groesseAusPlan(plan).cpu} CPU`;
  } catch {
    return `CPU ${NICHT_GEMESSEN}`;
  }
}

function beschreibeDatenbank(plan) {
  const staging = plan.nichtGemessen === undefined ? `${alsText(plan)} mit ${cpuDesPlans(plan)}` : `${NICHT_GEMESSEN} (${alsText(plan.nichtGemessen)})`;
  return `Staging ${staging}. ${PRODUKTION_IM_ANSTURM}`;
}

const beschreibeWechsel = (wechsel) => liste(wechsel.map(({ minute, server }) => `${server} ab Minute ${minute}`));

function phasenZeile(name, anrufeJeMinute, { server, ressourcen }) {
  const { cpu, verbindungenOffen } = ressourcen.datenbank;
  return [name, zahl(anrufeJeMinute), liste(server), prozent(ressourcen.server.cpu.durchschnittProzent), prozent(cpu.durchschnittProzent), zahl(verbindungenOffen.hoechst)];
}

function anrufeJeMinuteBeimSchrumpfen({ kundenwege }) {
  return (kundenwege?.bestandskunden + kundenwege?.neukunden) / SCHRUMPFPHASE_MIN;
}

function phasenTabelle(stufen, schrumpfen) {
  const zeilen = stufen.map((stufe, nummer) => phasenZeile(`Stufe ${nummer + 1}`, stufe.anrufeJeMinute, stufe));
  if (schrumpfen !== undefined) zeilen.push(phasenZeile("Schrumpfphase", anrufeJeMinuteBeimSchrumpfen(schrumpfen), schrumpfen));
  return tabelle(SPALTEN, zeilen);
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

export function fasseSkalierenZusammen({ ergebnis, urteil, stand }) {
  const { server, serverwechsel, neueServer, stufen, schrumpfen, verloreneAnrufe, unklareAnrufstarts, abgelehnt, antworten503, fehlerAnAnbieter, routen } = ergebnis;
  return [
    urteil.gruen ? "Urteil: grün" : `Urteil: rot (${urteil.gruende.join("; ")})`,
    `Server im Lauf: ${server.length === 0 ? NICHT_GEMESSEN : server.join(", ")}`,
    `Wechsel der Serverzahl: ${beschreibeWechsel(serverwechsel)}`,
    `Zeit bis zum ersten Aufruf eines neuen Servers: ${neueServer === undefined ? NICHT_GEMESSEN : zeitBisZumErstenAufruf(neueServer)}`,
    `Höchste Serverzahl, die der Datenbank noch Luft lässt: ${hoechsteServerzahlMitLuft(stufen.map(mitDatenbankCpu))}`,
    `Größe der Datenbank: ${beschreibeDatenbank(stand.datenbankPlan)}`,
    `Stufen in Anrufen je Minute: ${stufen.map(({ anrufeJeMinute }) => anrufeJeMinute).join(", ")}`,
    beschreibeSchrumpfen(schrumpfen),
    `Verlorene Anrufe: ${verloreneAnrufe ?? NICHT_GEMESSEN}, davon Anrufversuche mit unklarem Ausgang: ${unklareAnrufstarts ?? NICHT_GEMESSEN}`,
    ...beschreibeFehlerAnAnbieter(fehlerAnAnbieter),
    `503-Antworten an Kunden: ${antworten503 ?? NICHT_GEMESSEN}`,
    `Absagen, weil alles belegt war: ${abgelehnt ?? NICHT_GEMESSEN}`,
    beschreibeLangsameRouten(routen),
    phasenTabelle(stufen, schrumpfen),
    "Die CPU ist der Durchschnitt der Phase, die Verbindungen sind der Höchstwert.",
  ].join("\n\n");
}
