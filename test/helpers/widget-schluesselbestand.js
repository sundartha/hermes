import { seiteKenntSchluessel, woerterbuch } from "./widget-uebersetzung.js";

export function schluesselbestandAus(html) {
  const { WIDGET_SCHLUESSEL } = woerterbuch();
  seiteKenntSchluessel(html, WIDGET_SCHLUESSEL);
  return Object.freeze([...WIDGET_SCHLUESSEL]);
}
