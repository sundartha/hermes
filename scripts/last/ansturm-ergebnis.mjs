import { NUMMER_FRIST_MIN } from "./arten.mjs";
import { istZahl, nichtGemessen } from "./messwert.mjs";

const P95_PROZENT = 95;
const PROZENT = 100;
const MS_JE_SEKUNDE = 1000;
const NIEMAND_DA = "kein Käufer kam an";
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

export function fasseAnsturmZusammen(belege, kaeufer) {
  const angekommene = belege.filter(({ angekommen }) => angekommen === true);
  const niemand = angekommene.length === 0;
  return {
    kaeufer,
    angekommen: angekommene.length,
    wartezeitMs: niemand ? nichtGemessen(NIEMAND_DA) : fasseWartezeitZusammen(angekommene.map(({ wartezeitMs }) => wartezeitMs)),
    rufnummern: niemand ? nichtGemessen(NIEMAND_DA) : fasseRufnummernZusammen(angekommene),
  };
}

function beschreibe(messwert, gemessen) {
  return messwert.nichtGemessen === undefined ? gemessen(messwert) : `nicht gemessen (${messwert.nichtGemessen})`;
}

export function beschreibeAnsturm({ kaeufer, angekommen, wartezeitMs, rufnummern, abgewieseneStripeMeldungen }) {
  const wartezeit = beschreibe(wartezeitMs, ({ durchschnitt, p95 }) => `Durchschnitt ${alsSekunden(durchschnitt)}, p95 ${alsSekunden(p95)}`);
  const nummern = beschreibe(rufnummern, ({ anzahl, alleNachMs }) =>
    alleNachMs === null ? `${anzahl} von ${angekommen} Käufern haben nach ${NUMMER_FRIST_MIN} Minuten eine Rufnummer` : `alle nach ${alsSekunden(alleNachMs)} ab Beginn der Last`,
  );
  return [
    `${angekommen} von ${kaeufer} Käufern kamen angemeldet in ihrem Konto an.`,
    "",
    `- Wartezeit nach dem Bezahlen: ${wartezeit}`,
    `- Rufnummern: ${nummern}`,
    `- Abgewiesene Stripe-Meldungen: ${abgewieseneStripeMeldungen}`,
    "",
  ].join("\n");
}
