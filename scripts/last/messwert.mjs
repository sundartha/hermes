export const ABLESE_FRIST_MS = 5000;
const ZEHNTEL = 10;

export const nichtGemessen = (grund) => ({ nichtGemessen: grund });
export const istZahl = (wert) => Number.isFinite(wert);
export const aufZehntel = (wert) => Math.round(wert * ZEHNTEL) / ZEHNTEL;

export const bisZum = (ablesungen, endeMs) => ablesungen.filter(({ um }) => um <= endeMs);

export function fasseAblesungenZusammen(werte, grund) {
  const zahlen = werte.filter(istZahl);
  if (zahlen.length === 0) return nichtGemessen(grund);
  const summe = zahlen.reduce((gesamt, wert) => gesamt + wert, 0);
  return { durchschnitt: summe / zahlen.length, hoechst: Math.max(...zahlen), messungen: zahlen.length };
}
