import { grenzwert, PFLICHT } from "../launch-pruefliste.mjs";
import { bewerteLauf } from "./schwellen.mjs";

const RUNDUNG_MS = 2000;
const DAUER_RUNDUNG_MS = 1000;
const ABSCHALT_GRENZE_MS = grenzwert(PFLICHT.Q10.schwelle);
const AUSGANG_FELDER = Object.freeze(["result_state", "result_reason", "objective_achieved"]);

const haengt = (anruf) => anruf.status === null;

const ausgangVon = (anruf) => JSON.stringify(AUSGANG_FELDER.map((feld) => anruf[feld]));

function haeufigster(werte) {
  const anzahl = new Map();
  for (const wert of werte) anzahl.set(wert, (anzahl.get(wert) ?? 0) + 1);
  return [...anzahl].toSorted((links, rechts) => rechts[1] - links[1])[0]?.[0];
}

const betrifft = (anruf, fenster) => anruf.beginn <= fenster.endeMs && (anruf.ende ?? Infinity) >= fenster.umschaltenMs;

function vergleicheMitUngestoerten(anrufe, richtig, fensterListe) {
  const ungestoert = anrufe.filter((anruf) => richtig(anruf) && !fensterListe.some((fenster) => betrifft(anruf, fenster)));
  const ueblich = (richtung) => haeufigster(ungestoert.filter((anruf) => anruf.richtung === richtung).map(ausgangVon));
  return { richtig, ueblich, wieUngestoert: (anruf) => richtig(anruf) && ausgangVon(anruf) === ueblich(anruf.richtung) };
}

const OHNE_ANRUFE = Object.freeze({ betroffen: 0, ueberstanden: 0, ausgang: Object.freeze({ richtig: 0, falsch: 0, haengt: 0 }) });

function beurteileWechsel(anrufe, { richtig, ueblich, wieUngestoert }, fenster) {
  const betroffen = anrufe.filter((anruf) => betrifft(anruf, fenster));
  const gute = betroffen.filter(wieUngestoert);
  const ueberstanden = gute.filter((anruf) => anruf.beginn < fenster.umschaltenMs && anruf.ende >= fenster.sigtermMs + DAUER_RUNDUNG_MS);
  const gruende = [];
  if (betroffen.some((anruf) => richtig(anruf) && ueblich(anruf.richtung) !== undefined && !wieUngestoert(anruf))) gruende.push("anruf_weicht_ab");
  if (betroffen.some((anruf) => ueblich(anruf.richtung) === undefined)) gruende.push("vergleich_fehlt");
  if (ueberstanden.length === 0) gruende.push("kein_anruf_beim_abschalten");
  const haengend = betroffen.filter(haengt).length;
  const zahlen = {
    betroffen: betroffen.length,
    ueberstanden: ueberstanden.length,
    ausgang: { richtig: gute.length, falsch: betroffen.length - gute.length - haengend, haengt: haengend },
  };
  return { gruende, zahlen };
}

function beurteileNeustart(anrufe, vergleich, { fehlt, fenster }) {
  if (fenster === undefined) return { gruende: [fehlt], q9: { ...OHNE_ANRUFE, probe: "rot" } };
  const { gruende, zahlen } = beurteileWechsel(anrufe, vergleich, fenster);
  const probe = anrufe
    .filter((anruf) => anruf.richtung === "ausgehend" && anruf.beginn > fenster.endeMs)
    .toSorted((links, rechts) => links.beginn - rechts.beginn)[0];
  const probeGruen = probe !== undefined && vergleich.wieUngestoert(probe);
  if (!probeGruen) gruende.push("probe_rot");
  return { gruende, q9: { ...zahlen, probe: probeGruen ? "gruen" : "rot" } };
}

function beurteileDeploy(anrufe, vergleich, { fehlt, fenster }) {
  if (fenster === undefined) return { gruende: [fehlt], q10: { abschaltMs: null, ...OHNE_ANRUFE } };
  const { gruende, zahlen } = beurteileWechsel(anrufe, vergleich, fenster);
  const eigene = gruende.map((grund) => `deploy_${grund}`);
  if (fenster.abschaltMs >= ABSCHALT_GRENZE_MS) eigene.push("deploy_abschaltfrist_verfehlt");
  return { gruende: eigene, q10: { abschaltMs: fenster.abschaltMs, ...zahlen } };
}

export function bewerteAusfall(ergebnis, { gespraechMs }, { gruende: gruendeWechsel, neustart, deploy }) {
  const voll = (anruf) => anruf.ende !== null && anruf.ende - anruf.beginn >= gespraechMs - RUNDUNG_MS;
  const richtig = (anruf) => anruf.status === "completed" && voll(anruf) && anruf.zusammenfassung === true;
  const { anrufe } = ergebnis;
  const fensterListe = [neustart.fenster, deploy.fenster].filter((fenster) => fenster !== undefined);
  const vergleich = vergleicheMitUngestoerten(anrufe, richtig, fensterListe);
  const beimNeustart = beurteileNeustart(anrufe, vergleich, neustart);
  const beimDeploy = beurteileDeploy(anrufe, vergleich, deploy);
  const { gruende: ganzerLauf } = bewerteLauf(ergebnis);
  if (anrufe.some(haengt)) ganzerLauf.push("anruf_haengt");
  if (anrufe.some((anruf) => !haengt(anruf) && !richtig(anruf))) ganzerLauf.push("anruf_ergebnis_falsch");
  ganzerLauf.push(...gruendeWechsel);
  const gruende = [...ganzerLauf, ...beimNeustart.gruende, ...beimDeploy.gruende];
  const gruenFuer = (eigene) => ganzerLauf.length === 0 && eigene.length === 0;
  return {
    ergebnis: { ...ergebnis, q9: beimNeustart.q9, q10: beimDeploy.q10 },
    urteil: { gruen: gruende.length === 0, gruende },
    fragen: { q9: gruenFuer(beimNeustart.gruende), q10: gruenFuer(beimDeploy.gruende) },
  };
}
