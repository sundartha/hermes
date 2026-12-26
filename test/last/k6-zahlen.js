import { baueErgebnis } from "../../scripts/last/ergebnis.js";

const OHNE_FEHLER = Object.freeze({
  http_reqs: 1200,
  http_req_failed: 0,
  ablauf_fehler: 0,
  abgelehnt: 0,
  anrufe_gestartet: 60,
  anrufe_beendet: 60,
  dropped_iterations: 0,
});
const WARTEZEIT_MS = 1000;

export function ergebnisAusZahlen({ zahlen = {}, routen, ms }) {
  const zaehler = Object.entries({ ...OHNE_FEHLER, ...zahlen }).filter(([, wert]) => wert !== undefined);
  const metrics = {
    ...Object.fromEntries(zaehler.map(([name, wert]) => [name, { values: name === "http_req_failed" ? { passes: wert } : { count: wert } }])),
    ...Object.fromEntries(Object.keys(routen).map((name) => [name, { values: { avg: ms, "p(95)": ms } }])),
    anruf_wartezeit: { values: { max: WARTEZEIT_MS } },
  };
  return baueErgebnis({ metrics }, routen);
}
