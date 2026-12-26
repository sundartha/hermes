import assert from "node:assert/strict";
import { availableParallelism } from "node:os";
import test from "node:test";

import { ROOT } from "../helpers.js";
import { messeMitBeobachter, ohneDocker } from "./nachbau-hilfe.js";

const ZEITGRENZE_MS = 480_000;

test("Nachbau allein: Hermes, Postgres, Ersatz-Server und Lasttreiber dürfen auf allen Kernen des Rechners rechnen", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const { beobachtung } = await messeMitBeobachter(t, { verzeichnis: ROOT, last: "scheitert" });
  const anzahl = Object.entries(beobachtung.kerne).map(([teil, verteilungen]) => [teil, verteilungen.map((kerne) => kerne.split(",").length)]);
  const alle = [availableParallelism()];
  assert.deepEqual(Object.fromEntries(anzahl), { Hermes: alle, Postgres: alle, "Ersatz-Server": alle, Lasttreiber: alle }, `kein Teil ist auf einzelne Kerne festgelegt: ${JSON.stringify(beobachtung.kerne)}`);
});
