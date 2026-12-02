import assert from "node:assert/strict";
import { test } from "node:test";

import { legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";

const MANDANT = "t_widerruf_pg";
const VERSION = "widerruf-beginn-v1";
const JETZT_MS = Date.parse("2026-12-01T10:00:00.000Z");
const BEGINN = { at: "2026-12-01T10:00:00.000Z", version: VERSION };

test("Postgres: Zeitpunkt und Version der Zustimmung stehen nach einem Neustart weiter am Mandanten", async () => {
  const { store, runner } = await makePgTestStore();
  await legeMandantAn(store, MANDANT);
  await store.init();
  assert.equal(store.tenantWiderrufBeginn(MANDANT), null, "vorher keine Zustimmung");

  const erste = await store.widerrufBeginnErfassen(MANDANT, { nowMs: JETZT_MS, version: VERSION });
  assert.deepEqual(erste, { beginn: BEGINN, neu: true });

  const neuGestartet = makePgStore(runner);
  await neuGestartet.init();
  assert.deepEqual(neuGestartet.tenantWiderrufBeginn(MANDANT), BEGINN);

  const zweite = await neuGestartet.widerrufBeginnErfassen(MANDANT, { nowMs: JETZT_MS + 3_600_000, version: VERSION });
  assert.deepEqual(zweite, { beginn: BEGINN, neu: false });
});

test("Postgres: der Marker steht nach einem Neustart weiter am Mandanten", async () => {
  const { store, runner } = await makePgTestStore();
  await legeMandantAn(store, "t_marker_pg");
  await store.init();
  await store.aboBestaetigungMarkieren("t_marker_pg", "sub_pg_1");
  const neuGestartet = makePgStore(runner);
  await neuGestartet.init();
  assert.equal(neuGestartet.tenantAboBestaetigung("t_marker_pg"), "sub_pg_1");
});
