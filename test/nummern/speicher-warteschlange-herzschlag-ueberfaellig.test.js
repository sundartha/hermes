import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { createQueue } from "../../src/nummern/eingang.ts";

const INTERVALL_MS = 60_000;
const RESERVE_MS = 15 * 60_000;
const ZEITPLAN = "aufbewahrung";

test("speicher-warteschlange-herzschlag-ueberfaellig: ein Zeitplan ohne fertigen Lauf ist genau nach Intervall plus 15 min Reserve noch puenktlich und 1 ms spaeter ueberfaellig", async (t) => {
  assert.equal(config.store.queueBackend, "memory", "ohne QUEUE_BACKEND nimmt Hermes die Warteschlange im Speicher");
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 0 });
  const queue = createQueue();
  await queue.plane(ZEITPLAN, INTERVALL_MS, () => new Promise(() => {}));

  assert.deepEqual(await queue.ueberfaellige(), [], "direkt nach dem Planen ist nichts ueberfaellig");
  t.mock.timers.tick(INTERVALL_MS + RESERVE_MS);
  assert.deepEqual(
    await queue.ueberfaellige(),
    [],
    "auf der Grenze Intervall plus Reserve (ZEITPLAN_RESERVE_MS in src/nummern/queue/zeitplan-frist.ts) gilt der Zeitplan noch als puenktlich",
  );
  t.mock.timers.tick(1);
  assert.deepEqual(
    await queue.ueberfaellige(),
    [ZEITPLAN],
    "die Warteschlange merkt sich beim Planen Intervall und Startzeit und meldet den Zeitplan 1 ms nach der Grenze als ueberfaellig",
  );
});
