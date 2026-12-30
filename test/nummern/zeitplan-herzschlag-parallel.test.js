import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { neueUhr, verzoegerteWarteschlange } from "../gemeinsam/pgboss-umgebung.js";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const MINUTE_MS = 60_000;
const TAKT_MS = 15 * MINUTE_MS;
const FRIST_MS = TAKT_MS + 15 * MINUTE_MS;
const START_MS = Date.UTC(2026, 10, 1, 8, 5);
const ABFRAGE_DAUER_MS = 1000;
const ZEITPLAENE = 16;

test("Herzschlag-Parallel: 16 Zeitplaene mit je 1 s Abfragedauer antworten vor der Frist und nennen nur die ueberfaelligen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const clock = neueUhr();
  const { queue, zustand } = await verzoegerteWarteschlange(t, { clock });
  await clock.setTime(START_MS);
  const namen = Array.from({ length: ZEITPLAENE }, (_, index) => `plan${index}`);
  const gescheitert = namen.filter((_name, index) => index % 4 === 0);
  for (const name of namen)
    await queue.plane(name, TAKT_MS, async () => {
      if (gescheitert.includes(name)) throw new Error("Lauf gescheitert");
    });
  await clock.tick(11 * MINUTE_MS);
  await clock.tick(MINUTE_MS);
  await clock.setTime(START_MS + FRIST_MS + 1);
  zustand.verzoegert = true;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let ergebnis = null;
  const beantwortet = new EventEmitter();
  const antwort = queue.ueberfaellige().then((liste) => {
    ergebnis = liste;
    beantwortet.emit("aenderung");
  });
  const quellen = [beantwortet, zustand.ankunft];
  try {
    await warteBis(t, { quellen }, () => zustand.wartende.length > 0);
    t.mock.timers.tick(ABFRAGE_DAUER_MS);
    zustand.freigeben();
    await warteBis(t, { quellen }, () => ergebnis !== null || zustand.wartende.length > 0);
    assert.deepEqual(ergebnis, gescheitert, "die Antwort steht nach einer Abfragedauer fest, ohne weitere Abfrage");
  } finally {
    zustand.verzoegert = false;
    zustand.freigeben();
    await antwort;
    t.mock.timers.reset();
  }
});
