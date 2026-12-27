const CODE_ZEICHEN = 80;
const UNTERSCHIED_IM_ANFANG = 60;
const ZEICHEN_VOR_UNTERSCHIED = 20;
const DATENZEILE = "Mutation-Daten: ";

export const OHNE_ERGEBNIS = "ohne Ergebnis";

export function mutantErgebnis({ passend, geprueft, ausgeschlossen, frist }) {
  if (geprueft === passend) return { ergebnis: "überlebt", unbemerkt: true };
  const teile = [
    `nicht zu Ende geprüft, ${geprueft} von ${passend} Tests`,
    ...(frist ? ["Frist abgelaufen"] : []),
    ...(ausgeschlossen > 0 ? [`${ausgeschlossen} ausgeschlossen, weil schon ohne Fehler rot`] : []),
  ];
  return { ergebnis: teile.join(", "), unbemerkt: !frist };
}

function ausschnitt(zeichen, von) {
  const bis = von + CODE_ZEICHEN;
  return `${von > 0 ? "…" : ""}${zeichen.slice(von, bis).join("")}${zeichen.length > bis ? "…" : ""}`;
}

export function codePaar(original, ersatz) {
  const [vorher, nachher] = [original, ersatz].map((code) => Array.from(code.replaceAll(/\s+/g, " ")));
  const laenge = Math.max(vorher.length, nachher.length);
  const unterschied = vorher.findIndex((zeichen, index) => zeichen !== nachher[index]);
  const stelle = unterschied < 0 ? vorher.length : unterschied;
  const von = laenge <= CODE_ZEICHEN || stelle < UNTERSCHIED_IM_ANFANG ? 0 : stelle - ZEICHEN_VOR_UNTERSCHIED;
  return { original: ausschnitt(vorher, von), ersatz: ausschnitt(nachher, von) };
}

export function datenzeile({ schluessel, original, ersatz, ergebnis, unbemerkt }) {
  return `${DATENZEILE}${JSON.stringify({ stelle: schluessel.replace(/\/\d+$/, ""), original, ersatz, ergebnis, unbemerkt })}`;
}

export function datenAusZeilen(zeilen) {
  return zeilen.filter((zeile) => zeile.startsWith(DATENZEILE)).map((zeile) => JSON.parse(zeile.slice(DATENZEILE.length)));
}
