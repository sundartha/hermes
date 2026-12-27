export const HANDY_ANSICHT = Object.freeze({
  NICHT_VERBUNDEN: "nicht_verbunden",
  WARTET: "wartet",
  UNTERDRUECKT: "unterdrueckt",
  GESEHEN: "gesehen",
  ABGELAUFEN: "abgelaufen",
  VERBUNDEN: "verbunden",
});

export function handyAnsicht({ hermesNummer, privateNumber, handyFenster, abgelaufen = false }) {
  if (hermesNummer && handyFenster) return handyFenster.stand;
  if (hermesNummer && abgelaufen) return HANDY_ANSICHT.ABGELAUFEN;
  return privateNumber ? HANDY_ANSICHT.VERBUNDEN : HANDY_ANSICHT.NICHT_VERBUNDEN;
}
