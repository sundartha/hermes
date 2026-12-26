import assert from "node:assert/strict";
import { test } from "node:test";

import { baueBericht } from "../../scripts/last/bericht.mjs";
import { FEHLT, VERLORENE_ANRUFE, ersterSatz } from "./bericht-welt.js";
import { ergebnisAusZahlen } from "./k6-zahlen.js";

const RUNDEN = [0, 1, 2];
const ROUTEN = { route_app: 1000 };
const SCHNELL_MS = 100;
const LANGSAM_MS = 900;
const NIE_GEMESSEN = [FEHLT, FEHLT, FEHLT];
const FEHLER = /\bFehler\b/;
const ABGELEHNTE_ANRUFE = /abgelehnte Anrufe/i;
const OHNE_UNTERSCHIED = /^Kein Unterschied/;

const GRUEN = [
  { fall: "keine Seite hat Fehler", satz: OHNE_UNTERSCHIED },
  { fall: "beide haben gleich viele Fehler, nur in anderen Runden", alt: { ablauf_fehler: [2, 0, 0], anrufe_beendet: [60, 57, 60] }, neu: { ablauf_fehler: [0, 0, 2], anrufe_beendet: [57, 60, 60] }, satz: OHNE_UNTERSCHIED },
  { fall: "beide haben gleich viele Fehler, der neue braucht dafür weniger Anfragen", alt: { ablauf_fehler: [1, 1, 1], http_reqs: [1210, 1200, 1200] }, neu: { ablauf_fehler: [1, 1, 1] }, satz: OHNE_UNTERSCHIED },
  { fall: "beide haben gleich viele Fehler, der neue stellt in jeder Runde mehr Anfragen", alt: { http_req_failed: [1, 1, 1] }, neu: { http_req_failed: [1, 1, 1], http_reqs: [2500, 2500, 2500] }, satz: OHNE_UNTERSCHIED },
  { fall: "beide lehnen gleich viele Anrufe ab", alt: { abgelehnt: [3, 0, 0] }, neu: { abgelehnt: [0, 0, 3] }, satz: OHNE_UNTERSCHIED },
  { fall: "der neue hat weniger Fehler", alt: { ablauf_fehler: [2, 2, 2], anrufe_beendet: [59, 59, 59], abgelehnt: [1, 1, 1] }, satz: /^Besser/ },
  { fall: "der neue ist nur langsamer", neu: { ms: LANGSAM_MS }, satz: /^Schlechter: .*route_app/ },
  { fall: "nur Starts wurden verpasst", neu: { dropped_iterations: [0, 7, 0] }, satz: /^Kein Urteil/ },
];

const ROT = [
  { fall: "ein Ablauf scheitert in einer Runde", neu: { ablauf_fehler: [0, 1, 0] }, satz: FEHLER },
  { fall: "eine Anfrage scheitert in einer Runde", neu: { http_req_failed: [0, 0, 1] }, satz: FEHLER },
  { fall: "der neue hat mehr Fehler, stellt aber auch mehr Anfragen", alt: { ablauf_fehler: [1, 1, 1] }, neu: { ablauf_fehler: [2, 2, 2], http_reqs: [2500, 2500, 2500] }, satz: FEHLER },
  { fall: "der neue lehnt mehr Anrufe ab", neu: { abgelehnt: [30, 30, 30], anrufe_gestartet: [30, 30, 30], anrufe_beendet: [30, 30, 30] }, satz: ABGELEHNTE_ANRUFE },
  { fall: "ein Anruf geht verloren", neu: { anrufe_beendet: [60, 60, 59] }, satz: VERLORENE_ANRUFE },
  { fall: "ein Anruf geht verloren, während andere Fehler verschwinden und alles schneller wird", alt: { ablauf_fehler: [2, 2, 2], ms: LANGSAM_MS }, neu: { anrufe_beendet: [59, 60, 60] }, satz: VERLORENE_ANRUFE },
  { fall: "ein Anruf geht verloren, und zugleich wurden Starts verpasst", neu: { anrufe_beendet: [59, 60, 60], dropped_iterations: [0, 7, 0] }, satz: VERLORENE_ANRUFE },
];

const OFFEN = [
  { fall: "beim neuen startet kein Anruf", neu: { anrufe_gestartet: [0, 0, 0], anrufe_beendet: [0, 0, 0] }, satz: VERLORENE_ANRUFE },
  { fall: "beim neuen startet nur in einer Runde kein Anruf", neu: { anrufe_gestartet: [60, 0, 60], anrufe_beendet: [60, 0, 60] }, satz: VERLORENE_ANRUFE },
  { fall: "die Zahl der Fehler fehlt in einer Runde des alten", alt: { ablauf_fehler: [FEHLT, 0, 0] }, satz: FEHLER },
  { fall: "verlorene Anrufe sind auf keiner Seite gemessen", alt: { anrufe_beendet: NIE_GEMESSEN }, neu: { anrufe_beendet: NIE_GEMESSEN }, satz: VERLORENE_ANRUFE },
  { fall: "Fehler sind auf keiner Seite gemessen", alt: { ablauf_fehler: NIE_GEMESSEN }, neu: { ablauf_fehler: NIE_GEMESSEN }, satz: FEHLER },
  { fall: "abgelehnte Anrufe sind auf keiner Seite gemessen", alt: { abgelehnt: NIE_GEMESSEN }, neu: { abgelehnt: NIE_GEMESSEN }, satz: ABGELEHNTE_ANRUFE },
];

function dreiRunden({ ms = SCHNELL_MS, ...reihen } = {}) {
  return RUNDEN.map((runde) => ergebnisAusZahlen({ zahlen: Object.fromEntries(Object.entries(reihen).map(([name, reihe]) => [name, reihe[runde]])), routen: ROUTEN, ms }));
}

for (const [folge, ohneNeueFehler, faelle] of [
  ["keine neuen Fehler", true, GRUEN],
  ["neue Fehler, der erste Satz nennt sie", false, ROT],
  ["Fehlerfrage offen, der erste Satz sagt warum", false, OFFEN],
]) {
  for (const { fall, alt, neu, satz } of faelle) {
    test(`Vergleich zweier Stände, ${fall}: ${folge}`, () => {
      const bericht = baueBericht({ vorher: dreiRunden(alt), nachher: dreiRunden(neu), gepaart: true });
      assert.equal(bericht.ohneNeueFehler, ohneNeueFehler, bericht.markdown);
      assert.match(ersterSatz(bericht), satz);
    });
  }
}
