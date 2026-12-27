export const HANDY_ANSICHT = Object.freeze({
  NICHT_VERBUNDEN: "nicht_verbunden",
  WARTET: "wartet",
  UNTERDRUECKT: "unterdrueckt",
  GESEHEN: "gesehen",
  VERBUNDEN: "verbunden",
});

export function handyAnsicht({ hermesNummer, privateNumber, handyFenster }) {
  if (hermesNummer && handyFenster) return handyFenster.stand;
  return privateNumber ? HANDY_ANSICHT.VERBUNDEN : HANDY_ANSICHT.NICHT_VERBUNDEN;
}
