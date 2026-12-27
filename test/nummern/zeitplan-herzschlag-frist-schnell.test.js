import { test } from "node:test";
import assert from "node:assert/strict";
import { haengendeWarteschlange } from "../gemeinsam/pgboss-umgebung.js";

const ZEITGRENZE_MS = 120_000;
const FRIST_MS = 2000;
const NAMEN = ["aufbewahrung", "abgleich"];

async function bisTimerSteht() {
  for (let i = 0; i < 20; i++) await new Promise((fertig) => setImmediate(fertig));
}

test(
  "Herzschlag-Frist: hängt die Datenbank, gelten nach 2 Sekunden alle Zeitpläne als überfällig, eine Millisekunde vorher noch nicht",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    let datenbank;
    t.after(() => {
      t.mock.timers.reset();
      datenbank.haengt = false;
    });
    const { queue, zustand } = await haengendeWarteschlange(t);
    datenbank = zustand;
    for (const name of NAMEN) await queue.plane(name, 900_000, async () => undefined);
    zustand.haengt = true;
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let beantwortet = false;
    const antwort = queue.ueberfaellige().then((namen) => {
      beantwortet = true;
      return namen;
    });
    await bisTimerSteht();
    t.mock.timers.tick(FRIST_MS - 1);
    await bisTimerSteht();
    assert.equal(beantwortet, false);
    t.mock.timers.tick(1);
    await bisTimerSteht();
    assert.equal(beantwortet, true);
    assert.deepEqual(await antwort, NAMEN);
  },
);
