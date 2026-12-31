import { test } from "node:test";
import assert from "node:assert/strict";

import { GESUND, healthz } from "../gemeinsam/healthz-zeitplan-abruf.js";
import { neueUhr, pgBossUmgebung } from "../gemeinsam/pgboss-umgebung.js";

const ZEITGRENZE_MS = 120_000;
const MINUTE_MS = 60_000;
const MINUTEN_JE_TAG = 1440;
const UEBER_DER_RESERVE_MINUTEN = 17;
const HTTP_OK = 200;

async function seitEinemTagAngemeldet(t, namen) {
  const clock = neueUhr();
  const { db, queue } = await pgBossUmgebung(t, { clock });
  for (const name of namen) await queue.plane(name, MINUTE_MS, async () => undefined);
  await clock.setTime(clock.now() + MINUTEN_JE_TAG * MINUTE_MS);
  const laeufeJeMinute = async (name, { zustand, vonVorMinuten, bisVorMinuten }) => {
    await db.abfragen(
      `INSERT INTO pgboss.job (name, state, created_on, completed_on, policy)
       SELECT $1::text, $2::pgboss.job_state, ende - interval '1 second', ende, 'exclusive'
       FROM generate_series($3::int, $4::int) AS vor(minuten),
       LATERAL (SELECT to_timestamp($5::float8 / 1000) - vor.minuten * interval '1 minute' AS ende) AS lauf`,
      [`zeitplan_${name}`, zustand, bisVorMinuten, vonVorMinuten, clock.now()],
    );
  };
  return { queue, laeufeJeMinute };
}

test("Herzschlag viele Läufe: ein Zeitplan mit 1.440 erledigten Aufträgen und einem Erfolg vor einer Minute gilt nicht als überfällig", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { queue, laeufeJeMinute } = await seitEinemTagAngemeldet(t, ["minutentakt"]);
  await laeufeJeMinute("minutentakt", { zustand: "completed", vonVorMinuten: MINUTEN_JE_TAG, bisVorMinuten: 1 });
  assert.deepEqual(await healthz(queue), { status: HTTP_OK, koerper: GESUND });
});

test("Herzschlag viele Läufe: steht einer von zwei Zeitplänen seit 17 Minuten, ist nur dieser überfällig, und Healthz zählt ihn", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { queue, laeufeJeMinute } = await seitEinemTagAngemeldet(t, ["laeuft", "steht"]);
  await laeufeJeMinute("laeuft", { zustand: "completed", vonVorMinuten: MINUTEN_JE_TAG, bisVorMinuten: 1 });
  await laeufeJeMinute("steht", { zustand: "completed", vonVorMinuten: MINUTEN_JE_TAG, bisVorMinuten: UEBER_DER_RESERVE_MINUTEN });
  t.mock.method(console, "error", () => {});
  assert.deepEqual(await queue.ueberfaellige(), ["steht"]);
  assert.deepEqual(await healthz(queue), { status: HTTP_OK, koerper: { ...GESUND, zeitplaeneUeberfaellig: 1 } });
});

test("Herzschlag viele Läufe: gescheiterte Läufe nach dem letzten Erfolg verdecken den Stillstand nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { queue, laeufeJeMinute } = await seitEinemTagAngemeldet(t, ["scheitert"]);
  await laeufeJeMinute("scheitert", { zustand: "completed", vonVorMinuten: UEBER_DER_RESERVE_MINUTEN, bisVorMinuten: UEBER_DER_RESERVE_MINUTEN });
  await laeufeJeMinute("scheitert", { zustand: "failed", vonVorMinuten: UEBER_DER_RESERVE_MINUTEN - 1, bisVorMinuten: 1 });
  t.mock.method(console, "error", () => {});
  assert.deepEqual(await healthz(queue), { status: HTTP_OK, koerper: { ...GESUND, zeitplaeneUeberfaellig: 1 } });
});
