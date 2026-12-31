import assert from "node:assert/strict";
import test from "node:test";

import { echtesDockerMitEingriff, ohneDocker } from "./nachbau-hilfe.js";
import { npmMitPaketenDesLaufs, pruefeAufgeraeumt, standDesLaufs, vergleiche, weitererCommit } from "./vergleich-hilfe.js";

const ZEITGRENZE_MS = 480_000;
const EXIT_NEUE_FEHLER = 1;
const ALLE_ERGEBNISSE = ["bericht.md", ...[1, 2, 3].flatMap((runde) => [`runde-${runde}-alt.json`, `runde-${runde}-neu.json`])];

const { repo } = standDesLaufs();
const ALT = weitererCommit(repo, "alter Stand");
const NEU = weitererCommit(repo, "neuer Stand");

async function vergleicheStaende(t, last) {
  const docker = echtesDockerMitEingriff(t);
  const lauf = await vergleiche(t, { repo, staende: [`--alt=${ALT}`, `--neu=${NEU}`], pfad: npmMitPaketenDesLaufs(docker.pfad), last });
  assert.deepEqual(lauf.dateien, ALLE_ERGEBNISSE, `alle Runden und der Bericht liegen da:\n${lauf.ausgabe}`);
  assert.equal(lauf.lies("bericht.md"), lauf.zusammenfassung, "der Bericht steht genau einmal in der Zusammenfassung");
  pruefeAufgeraeumt(lauf, docker);
  return { ...lauf, satz: lauf.zusammenfassung.split("\n")[0] };
}

test("Lasttest: verliert der neue Stand einen Anruf, den der alte nicht verliert, endet der Lauf rot, und der ganze Bericht ist trotzdem da", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const lauf = await vergleicheStaende(t, { [ALT]: { ms: 1000 }, [NEU]: { ms: 500, fehler: { 2: { anrufe_beendet: 59 } } } });
  assert.equal(lauf.status, EXIT_NEUE_FEHLER, `ein neuer verlorener Anruf macht den Lauf rot:\n${lauf.ausgabe}`);
  assert.match(lauf.satz, /schlechter: verlorene Anrufe/i);
  assert.match(lauf.zusammenfassung, /^\| verlorene Anrufe \| 0 \| 0\.333 \| – \| schlechter \|$/m);
  assert.match(lauf.zusammenfassung, /^\| route_place_call \| 1000 ms \| 500 ms \| -50 % \| besser \|/m);
});
