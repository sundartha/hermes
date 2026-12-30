import { NUMMER_FRIST_MIN } from "./arten.mjs";
import { KAUFSCHRITTE } from "./ergebnis.js";
import { istZahl, nichtGemessen } from "./messwert.mjs";
import { ressourcenTabelle } from "./ressourcen.mjs";

const P95_PROZENT = 95;
const PROZENT = 100;
const MS_JE_SEKUNDE = 1000;
const SCHRITTFOLGE = Object.values(KAUFSCHRITTE);
const NIEMAND_DA = "kein Käufer kam an";
const DEZIMAL = new Intl.NumberFormat("de-DE");
const EINE_NACHKOMMASTELLE = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1 });

const alsSekunden = (ms) => `${EINE_NACHKOMMASTELLE.format(ms / MS_JE_SEKUNDE)} s`;

function fasseWartezeitZusammen(wartezeiten) {
  const sortiert = [...wartezeiten].sort((links, rechts) => links - rechts);
  const summe = sortiert.reduce((gesamt, wert) => gesamt + wert, 0);
  return { durchschnitt: summe / sortiert.length, p95: sortiert[Math.ceil((sortiert.length * P95_PROZENT) / PROZENT) - 1] };
}

function fasseRufnummernZusammen(angekommene) {
  const zeiten = angekommene.map(({ rufnummerNachMs }) => rufnummerNachMs).filter(istZahl);
  return { anzahl: zeiten.length, alleNachMs: zeiten.length === angekommene.length ? Math.max(...zeiten) : null };
}

function fasseGescheiterteZusammen(gescheiterte, ohneErgebnis) {
  const gruppen = new Map();
  for (const { schritt, grund } of gescheiterte) {
    const schluessel = `${schritt}: ${grund}`;
    const anzahl = (gruppen.get(schluessel)?.anzahl ?? 0) + 1;
    gruppen.set(schluessel, { schritt, grund, anzahl });
  }
  const nachSchritt = [...gruppen.values()].sort((links, rechts) => SCHRITTFOLGE.indexOf(links.schritt) - SCHRITTFOLGE.indexOf(rechts.schritt));
  const alle = ohneErgebnis > 0 ? [...nachSchritt, { grund: "ohne Ergebnis", anzahl: ohneErgebnis }] : nachSchritt;
  return alle.sort((links, rechts) => rechts.anzahl - links.anzahl);
}

export function fasseAnsturmZusammen(belege, kaeufer) {
  const angekommene = belege.filter(({ angekommen }) => angekommen === true);
  const gescheiterte = belege.filter(({ angekommen }) => angekommen === false);
  const niemand = angekommene.length === 0;
  return {
    kaeufer,
    angekommen: angekommene.length,
    gescheitert: fasseGescheiterteZusammen(gescheiterte, kaeufer - angekommene.length - gescheiterte.length),
    wartezeitMs: niemand ? nichtGemessen(NIEMAND_DA) : fasseWartezeitZusammen(angekommene.map(({ wartezeitMs }) => wartezeitMs)),
    rufnummern: niemand ? nichtGemessen(NIEMAND_DA) : fasseRufnummernZusammen(angekommene),
    gescheiterteLadevorgaenge: belege.reduce((summe, { gescheiterteLadevorgaenge = 0 }) => summe + gescheiterteLadevorgaenge, 0),
  };
}

function beschreibe(messwert, gemessen) {
  return messwert.nichtGemessen === undefined ? gemessen(messwert) : `nicht gemessen (${messwert.nichtGemessen})`;
}

function beschreibeGescheiterte(gescheitert) {
  if (gescheitert.length === 0) return [];
  const zeilen = gescheitert.map(({ schritt, grund, anzahl }) => `- ${schritt === undefined ? grund : `${schritt}: ${grund}`}: ${anzahl} Käufer`);
  return ["Nicht angekommen, nach Schritt und Grund:", "", ...zeilen, ""];
}

const beschreibeGrenze = ({ cpu, speicherMb }) => `${DEZIMAL.format(cpu)} CPU und ${speicherMb} MB`;

function beschreibeGroesse({ server, datenbank }) {
  return `${server.anzahl} Server mit ${server.anzahl > 1 ? "je " : ""}${beschreibeGrenze(server)}, Datenbank mit ${beschreibeGrenze(datenbank)}`;
}

export const ungueltigText = (grund) => `Ungültig: ${grund}`;

export function beschreibeWartezeit({ wartezeitMs }) {
  return beschreibe(wartezeitMs, ({ durchschnitt, p95 }) => `Durchschnitt ${alsSekunden(durchschnitt)}, p95 ${alsSekunden(p95)}`);
}

export function beschreibeRufnummern({ rufnummern, angekommen }) {
  return beschreibe(rufnummern, ({ anzahl, alleNachMs }) =>
    alleNachMs === null ? `${anzahl} von ${angekommen} Käufern haben nach ${NUMMER_FRIST_MIN} Minuten eine Rufnummer` : `alle nach ${alsSekunden(alleNachMs)} ab Beginn der Last`,
  );
}

export const warneUngueltig = (grund) => `::warning title=Ansturm::${ungueltigText(grund)}`;

export function beschreibeAnsturm({ gueltig, grund, ressourcen, groesse, kaeufer, angekommen, gescheitert, wartezeitMs, rufnummern, dateienJeKaeufer, dateienAusZwischenspeicher, gescheiterteLadevorgaenge, abgewieseneStripeMeldungen, abgewieseneStripeAufrufe }) {
  return [
    ...(gueltig ? [] : [ungueltigText(grund), ""]),
    `${angekommen} von ${kaeufer} Käufern kamen angemeldet in ihrem Konto an.`,
    "",
    ...beschreibeGescheiterte(gescheitert),
    `- Größe: ${beschreibeGroesse(groesse)}`,
    `- Wartezeit nach dem Bezahlen: ${beschreibeWartezeit({ wartezeitMs })}`,
    `- Rufnummern: ${beschreibeRufnummern({ rufnummern, angekommen })}`,
    `- Dateien der Website je Käufer: ${dateienJeKaeufer}, davon ${dateienAusZwischenspeicher} wie in der Produktion aus dem Zwischenspeicher und nicht von Hermes`,
    `- Gescheiterte Ladevorgänge: ${gescheiterteLadevorgaenge}`,
    `- Abgewiesene Stripe-Meldungen: ${beschreibe(abgewieseneStripeMeldungen, String)}`,
    `- Abgewiesene Stripe-Aufrufe: ${beschreibe(abgewieseneStripeAufrufe, String)}`,
    "",
    "## Ressourcen",
    "",
    "Gemessen vom Beginn der Last, bis der letzte Käufer angekommen oder gescheitert ist.",
    "",
    ressourcenTabelle(ressourcen),
    "",
  ].join("\n");
}

export function meldeAnsturm(ergebnis, { seite, ausgabe }) {
  const text = beschreibeAnsturm(ergebnis);
  ausgabe(text);
  if (!ergebnis.gueltig) ausgabe(warneUngueltig(ergebnis.grund));
  seite(text);
}
