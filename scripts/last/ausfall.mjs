import { bewerteLauf } from "./schwellen.mjs";

const RUNDUNG_MS = 2000;

const haengt = (anruf) => anruf.status === null;

export function bewerteAusfall(ergebnis, { gespraechMs }) {
  const voll = (anruf) => anruf.ende !== null && anruf.ende - anruf.beginn >= gespraechMs - RUNDUNG_MS;
  const richtig = (anruf) => anruf.status === "completed" && voll(anruf) && anruf.zusammenfassung === true;
  const { gruende } = bewerteLauf(ergebnis);
  const { anrufe } = ergebnis;
  if (anrufe.some(haengt)) gruende.push("anruf_haengt");
  if (anrufe.some((anruf) => !haengt(anruf) && !richtig(anruf))) gruende.push("anruf_ergebnis_falsch");
  return { gruen: gruende.length === 0, gruende };
}
