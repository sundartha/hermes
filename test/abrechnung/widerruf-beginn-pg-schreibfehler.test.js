import assert from "node:assert/strict";
import { test } from "node:test";

import { legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";

const MANDANT = "t_widerruf_pg_fehler";
const VERSION = "widerruf-beginn-v1";
const JETZT_MS = Date.parse("2026-12-01T10:00:00.000Z");
const BEGINN = { at: "2026-12-01T10:00:00.000Z", version: VERSION };

test("Postgres: nach einem einmaligen Schreibfehler schreibt der zweite Aufruf binnen 24 Stunden denselben Zeitpunkt, und er übersteht den Neustart", async () => {
  const { store: aufbau, runner } = await makePgTestStore();
  await legeMandantAn(aufbau, MANDANT);
  let offeneFehler = 1;
  let versuche = 0;
  const scheiterndRunner = {
    withClient: (fn) =>
      runner.withClient((client) =>
        fn({
          ...client,
          query: (text, params) => {
            if (/UPDATE tenant SET[\s\S]*widerruf_beginn_at/.test(text)) {
              versuche += 1;
              if (offeneFehler > 0) {
                offeneFehler -= 1;
                return Promise.reject(new Error("Schreibfehler"));
              }
            }
            return client.query(text, params);
          },
        }),
      ),
  };
  const store = makePgStore(scheiterndRunner);
  await store.init();

  await assert.rejects(store.widerrufBeginnErfassen(MANDANT, { nowMs: JETZT_MS, version: VERSION }));

  const zweite = await store.widerrufBeginnErfassen(MANDANT, { nowMs: JETZT_MS + 3_600_000, version: VERSION });
  assert.deepEqual(zweite.beginn, BEGINN);
  assert.equal(versuche, 2, "der zweite Aufruf schreibt erneut");

  const dritte = await store.widerrufBeginnErfassen(MANDANT, { nowMs: JETZT_MS + 7_200_000, version: VERSION });
  assert.deepEqual(dritte, { beginn: BEGINN, neu: false });
  assert.equal(versuche, 2, "ein bestätigter Wert wird nicht noch einmal geschrieben");

  const neuGestartet = makePgStore(runner);
  await neuGestartet.init();
  assert.deepEqual(neuGestartet.tenantWiderrufBeginn(MANDANT), BEGINN);
});
