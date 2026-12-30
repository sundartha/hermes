import { abwarten } from "../../tools/deploy-weg/takt.mjs";
import { frageErsatz } from "./ressourcen.mjs";

const TAKT_MS = 5000;
const LESE_FRIST_MS = 60_000;
const NICHT_VERFUEGBAR = 503;
const KEINE_ANTWORT = "keine";
const NICHT_GEMESSEN = "nicht gemessen";

export async function leseFehlerVonHermes({ abfrage, ersatz, uhr }) {
  const { wert } = await abwarten({ uhr, taktMs: TAKT_MS, schutzgrenzeMs: LESE_FRIST_MS }, async () => (await frageErsatz({ abfrage, ersatz })).status);
  const { startkennung, fehlerVonHermes: fehler } = wert ?? {};
  return typeof startkennung === "string" && Array.isArray(fehler) ? { startkennung, fehler } : undefined;
}

const anzahlIn = (fehler, { pfad, antwort }) => fehler.find((einer) => einer.pfad === pfad && einer.antwort === antwort)?.anzahl ?? 0;

export function neueFehlerVonHermes(vorher, nachher) {
  if (vorher === undefined || nachher === undefined || vorher.startkennung !== nachher.startkennung) return undefined;
  return nachher.fehler.map((fehler) => ({ ...fehler, anzahl: fehler.anzahl - anzahlIn(vorher.fehler, fehler) })).filter(({ anzahl }) => anzahl > 0);
}

const mit503 = ({ antwort }) => antwort === NICHT_VERFUEGBAR;
const ausgeblieben = ({ antwort }) => antwort === KEINE_ANTWORT;
const andererFehler = (fehler) => !mit503(fehler) && !ausgeblieben(fehler);

function zahlUndPfade(fehler) {
  if (fehler.length === 0) return "0";
  const gesamt = fehler.reduce((summe, { anzahl }) => summe + anzahl, 0);
  return `${gesamt} (${fehler.map(({ pfad, antwort, anzahl }) => `${anzahl}x ${antwort} an ${pfad}`).join(", ")})`;
}

const zeile503 = (fehler) => `503-Antworten an Anbieter: ${zahlUndPfade(fehler.filter(mit503))}`;

export function gruendeDerFehlerAnAnbieter(fehler) {
  if (fehler === undefined) return [`503-Antworten ${NICHT_GEMESSEN}`];
  return fehler.some(mit503) ? [zeile503(fehler)] : [];
}

export function beschreibeFehlerAnAnbieter(fehler) {
  if (fehler === undefined) return ["503-Antworten", "Andere Serverfehler", "Ausgebliebene Antworten"].map((name) => `${name} an Anbieter: ${NICHT_GEMESSEN}`);
  return [
    zeile503(fehler),
    `Andere Serverfehler an Anbieter: ${zahlUndPfade(fehler.filter(andererFehler))}`,
    `Ausgebliebene Antworten an Anbieter: ${zahlUndPfade(fehler.filter(ausgeblieben))}`,
  ];
}
