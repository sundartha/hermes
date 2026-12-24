import { bewerteLauf } from "./schwellen.mjs";

const RUNDUNG_MS = 2000;
const DAUER_RUNDUNG_MS = 1000;
const AUSGANG_FELDER = Object.freeze(["result_state", "result_reason", "objective_achieved"]);

const haengt = (anruf) => anruf.status === null;

const ausgangVon = (anruf) => JSON.stringify(AUSGANG_FELDER.map((feld) => anruf[feld]));

function haeufigster(werte) {
  const anzahl = new Map();
  for (const wert of werte) anzahl.set(wert, (anzahl.get(wert) ?? 0) + 1);
  return [...anzahl].toSorted((links, rechts) => rechts[1] - links[1])[0]?.[0];
}

function beurteileNeustart(anrufe, richtig, fenster) {
  const betrifft = (anruf) => anruf.beginn <= fenster.endeMs && (anruf.ende ?? Infinity) >= fenster.umschaltenMs;
  const ungestoert = anrufe.filter((anruf) => !betrifft(anruf) && richtig(anruf));
  const vergleich = (richtung) => haeufigster(ungestoert.filter((anruf) => anruf.richtung === richtung).map(ausgangVon));
  const wieUngestoert = (anruf) => richtig(anruf) && ausgangVon(anruf) === vergleich(anruf.richtung);
  const betroffen = anrufe.filter(betrifft);
  const gute = betroffen.filter(wieUngestoert);
  const ueberstanden = gute.filter((anruf) => anruf.beginn < fenster.umschaltenMs && anruf.ende >= fenster.sigtermMs + DAUER_RUNDUNG_MS);
  const probe = anrufe
    .filter((anruf) => anruf.richtung === "ausgehend" && anruf.beginn > fenster.endeMs)
    .toSorted((links, rechts) => links.beginn - rechts.beginn)[0];
  const probeGruen = probe !== undefined && wieUngestoert(probe);
  const gruende = [];
  if (betroffen.some((anruf) => richtig(anruf) && vergleich(anruf.richtung) !== undefined && !wieUngestoert(anruf))) gruende.push("anruf_weicht_ab");
  if (betroffen.some((anruf) => vergleich(anruf.richtung) === undefined)) gruende.push("vergleich_fehlt");
  if (ueberstanden.length === 0) gruende.push("kein_anruf_beim_abschalten");
  if (!probeGruen) gruende.push("probe_rot");
  const haengend = betroffen.filter(haengt).length;
  const q9 = {
    betroffen: betroffen.length,
    ueberstanden: ueberstanden.length,
    ausgang: { richtig: gute.length, falsch: betroffen.length - gute.length - haengend, haengt: haengend },
    probe: probeGruen ? "gruen" : "rot",
  };
  return { gruende, q9 };
}

const OHNE_BELEG = Object.freeze({
  gruende: [],
  q9: Object.freeze({ betroffen: 0, ueberstanden: 0, ausgang: Object.freeze({ richtig: 0, falsch: 0, haengt: 0 }), probe: "rot" }),
});

export function bewerteAusfall(ergebnis, { gespraechMs }, neustart) {
  const voll = (anruf) => anruf.ende !== null && anruf.ende - anruf.beginn >= gespraechMs - RUNDUNG_MS;
  const richtig = (anruf) => anruf.status === "completed" && voll(anruf) && anruf.zusammenfassung === true;
  const { anrufe } = ergebnis;
  const { gruende: gruendeNeustart, q9 } = neustart.fenster === undefined ? OHNE_BELEG : beurteileNeustart(anrufe, richtig, neustart.fenster);
  const { gruende } = bewerteLauf(ergebnis);
  if (anrufe.some(haengt)) gruende.push("anruf_haengt");
  if (anrufe.some((anruf) => !haengt(anruf) && !richtig(anruf))) gruende.push("anruf_ergebnis_falsch");
  gruende.push(...neustart.gruende, ...gruendeNeustart);
  return { ergebnis: { ...ergebnis, q9 }, urteil: { gruen: gruende.length === 0, gruende } };
}
