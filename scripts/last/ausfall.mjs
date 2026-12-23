import { bewerteLauf } from "./schwellen.mjs";

const haengt = (anruf) => anruf.status === null;
const richtig = (anruf) => anruf.status === "completed" && anruf.ende !== null && anruf.zusammenfassung === true;

export function bewerteAusfall(ergebnis) {
  const { gruende } = bewerteLauf(ergebnis);
  const { anrufe } = ergebnis;
  if (anrufe.some(haengt)) gruende.push("anruf_haengt");
  if (anrufe.some((anruf) => !haengt(anruf) && !richtig(anruf))) gruende.push("anruf_ergebnis_falsch");
  return { gruen: gruende.length === 0, gruende };
}
