import assert from "node:assert/strict";
import { test } from "node:test";

import { pgBossUmgebungAufTestdatenbank } from "../gemeinsam/pgboss-umgebung.js";

const INTERVALL_MS = 15 * 60_000;
const RESERVE_MS = 15 * 60_000;
const MERKDAUER_MS = 60_000;
const BEGINN_MS = Date.UTC(2026, 10, 1, 8, 7, 0);
const ZEITPLAN = "aufbewahrung";

test("pgboss-herzschlag-ohne-eigene-uhr: ohne eigene Uhr ist ein Zeitplan ohne fertigen Lauf genau nach Intervall plus 15 min Reserve noch puenktlich und eine Minute spaeter ueberfaellig", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: BEGINN_MS });
  const { queue } = await pgBossUmgebungAufTestdatenbank(t);
  await queue.plane(ZEITPLAN, INTERVALL_MS, () => new Promise(() => {}));

  assert.deepEqual(await queue.ueberfaellige(), [], "direkt nach dem Planen ist nichts ueberfaellig");
  t.mock.timers.tick(INTERVALL_MS + RESERVE_MS);
  assert.deepEqual(
    await queue.ueberfaellige(),
    [],
    "auf der Grenze Intervall plus Reserve (ZEITPLAN_RESERVE_MS in src/nummern/queue/zeitplan-frist.ts) gilt der Zeitplan noch als puenktlich",
  );
  t.mock.timers.tick(MERKDAUER_MS);
  assert.deepEqual(
    await queue.ueberfaellige(),
    [ZEITPLAN],
    "ohne eigene Uhr misst die pg-boss-Warteschlange Planzeit und Abfragezeit mit der Uhr des Prozesses und meldet den Zeitplan spaetestens 60 s nach der Grenze als ueberfaellig",
  );
});
