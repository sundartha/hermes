import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";

import { registerPublicRoutes } from "../../src/app.js";
import { mitRoutenServer } from "../anrufe/routen-server.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { neueUhr, pgBossUmgebung, verzoegerteWarteschlange } from "../gemeinsam/pgboss-umgebung.js";

const ZEITGRENZE_MS = 120_000;
const MINUTE_MS = 60_000;
const MINUTEN_JE_TAG = 1440;
const UEBER_DER_RESERVE_MINUTEN = 17;
const HTTP_OK = 200;
const COMMIT = "b8c0ffee";
const GESUND = { ok: true, commit: COMMIT };
const LOGZEILE = "[zeitplan] Herzschlag überfällig:";
const OHNE_POOL = { poolZustand: () => null };

async function healthz(queue) {
  const router = express.Router();
  registerPublicRoutes({
    app: router,
    config: { server: { deployedCommit: COMMIT, webDistDir: "kein-web" } },
    store: OHNE_POOL,
    healthzOptionen: { zeitplaene: queue.ueberfaellige },
  });
  return mitRoutenServer(router, async (basis) => {
    const antwort = await abrufMitFrist(`${basis}/healthz`);
    return { status: antwort.status, koerper: await antwort.json() };
  });
}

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

function gemeldeteZeitplaene(fehlerlog) {
  const zeilen = fehlerlog.mock.calls.map((aufruf) => aufruf.arguments.join(" "));
  return zeilen.filter((zeile) => zeile.startsWith(LOGZEILE));
}

test("Herzschlag viele Läufe: ein Zeitplan mit 1.440 erledigten Aufträgen und einem Erfolg vor einer Minute gilt nicht als überfällig", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { queue, laeufeJeMinute } = await seitEinemTagAngemeldet(t, ["minutentakt"]);
  await laeufeJeMinute("minutentakt", { zustand: "completed", vonVorMinuten: MINUTEN_JE_TAG, bisVorMinuten: 1 });
  assert.deepEqual(await healthz(queue), { status: HTTP_OK, koerper: GESUND });
});

test("Herzschlag viele Läufe: steht einer von zwei Zeitplänen seit 17 Minuten, meldet Healthz nur diesen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { queue, laeufeJeMinute } = await seitEinemTagAngemeldet(t, ["laeuft", "steht"]);
  await laeufeJeMinute("laeuft", { zustand: "completed", vonVorMinuten: MINUTEN_JE_TAG, bisVorMinuten: 1 });
  await laeufeJeMinute("steht", { zustand: "completed", vonVorMinuten: MINUTEN_JE_TAG, bisVorMinuten: UEBER_DER_RESERVE_MINUTEN });
  const fehlerlog = t.mock.method(console, "error", () => {});
  const antwort = await healthz(queue);
  assert.deepEqual(gemeldeteZeitplaene(fehlerlog), [`${LOGZEILE} steht`]);
  assert.deepEqual(antwort, { status: HTTP_OK, koerper: { ...GESUND, zeitplaeneUeberfaellig: 1 } });
});

test("Herzschlag viele Läufe: gescheiterte Läufe nach dem letzten Erfolg verdecken den Stillstand nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { queue, laeufeJeMinute } = await seitEinemTagAngemeldet(t, ["scheitert"]);
  await laeufeJeMinute("scheitert", { zustand: "completed", vonVorMinuten: UEBER_DER_RESERVE_MINUTEN, bisVorMinuten: UEBER_DER_RESERVE_MINUTEN });
  await laeufeJeMinute("scheitert", { zustand: "failed", vonVorMinuten: UEBER_DER_RESERVE_MINUTEN - 1, bisVorMinuten: 1 });
  t.mock.method(console, "error", () => {});
  assert.deepEqual(await healthz(queue), { status: HTTP_OK, koerper: { ...GESUND, zeitplaeneUeberfaellig: 1 } });
});

test("Herzschlag viele Läufe: ein Abruf von Healthz stellt der Datenbank für alle Zeitpläne zusammen eine Abfrage", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { queue, zustand } = await verzoegerteWarteschlange(t, { clock: neueUhr() });
  for (const name of ["erster", "zweiter", "dritter"]) await queue.plane(name, MINUTE_MS, async () => undefined);
  let angekommen = 0;
  let beantwortet = false;
  zustand.verzoegert = true;
  const abruf = healthz(queue).finally(() => {
    beantwortet = true;
  });
  while (!beantwortet) {
    angekommen += zustand.wartende.length;
    zustand.freigeben();
    await new Promise((weiter) => setImmediate(weiter));
  }
  zustand.verzoegert = false;
  const antwort = await abruf;
  assert.deepEqual(antwort, { status: HTTP_OK, koerper: GESUND });
  assert.equal(angekommen, 1, "Abfragen, die für einen Abruf bei der Datenbank ankamen");
});
