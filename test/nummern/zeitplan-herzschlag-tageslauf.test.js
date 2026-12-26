import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";

import { registerPublicRoutes } from "../../src/app.js";
import { mitRoutenServer } from "../anrufe/routen-server.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { neueUhr, pgBossUmgebung } from "../gemeinsam/pgboss-umgebung.js";

const ZEITGRENZE_MS = 120_000;
const MINUTE_MS = 60_000;
const TAG_MS = 24 * 60 * MINUTE_MS;
const RESERVE_MS = 15 * MINUTE_MS;
const KURZ_VOR_MITTERNACHT_MS = Date.UTC(2026, 10, 1, 23, 58);
const SCHRITTE_BIS_NACH_DEM_LAUF = 6;
const HTTP_OK = 200;
const COMMIT = "b8c0ffee";
const GESUND = { ok: true, commit: COMMIT };
const NAME = "tageslauf";
const ZEITPLAN_JOB = `zeitplan_${NAME}`;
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

async function minutenweise(clock, vorJedemSchritt = async () => undefined) {
  for (let schritt = 0; schritt < SCHRITTE_BIS_NACH_DEM_LAUF; schritt++) {
    await vorJedemSchritt();
    await clock.tick(MINUTE_MS);
  }
}

async function raeumePgBossAuf(db, clock) {
  const { rows } = await db.abfragen(
    `INSERT INTO pgboss.job (name, state, created_on, completed_on, deletion_seconds, policy)
     SELECT $1::text, 'completed', alt.ende, alt.ende, 1, 'exclusive'
     FROM (SELECT to_timestamp($2::float8 / 1000) - interval '10 days' AS ende) AS alt
     RETURNING id`,
    [ZEITPLAN_JOB, clock.now()],
  );
  await minutenweise(clock, () => db.abfragen("UPDATE pgboss.queue SET maintain_on = NULL"));
  const uebrig = await db.abfragen("SELECT id FROM pgboss.job WHERE id = $1", [rows[0].id]);
  assert.equal(uebrig.rows.length, 0, "Vorbedingung: pg-boss hat abgelaufene Aufträge des Zeitplans gelöscht");
}

async function heutigerLaufLaeuftNoch(t) {
  let freigeben;
  const blockiert = new Promise((fertig) => {
    freigeben = fertig;
  });
  t.after(() => freigeben());
  const clock = neueUhr();
  const { db, queue } = await pgBossUmgebung(t, { clock });
  let begonnen = 0;
  await queue.plane(NAME, TAG_MS, async () => {
    begonnen++;
    if (begonnen > 1) await blockiert;
  });

  await clock.setTime(KURZ_VOR_MITTERNACHT_MS);
  await minutenweise(clock);
  const { rows } = await db.abfragen("SELECT completed_on FROM pgboss.job WHERE name = $1 AND state = 'completed'", [ZEITPLAN_JOB]);
  assert.equal(rows.length, 1, "Vorbedingung: der gestrige Lauf hatte Erfolg");
  const letzterErfolgMs = new Date(rows[0].completed_on).getTime();

  await clock.setTime(KURZ_VOR_MITTERNACHT_MS + TAG_MS);
  await raeumePgBossAuf(db, clock);
  assert.equal(begonnen, 2, "Vorbedingung: der heutige Lauf hat begonnen und ist nicht fertig");
  const seitErfolgMs = clock.now() - letzterErfolgMs;
  assert.ok(seitErfolgMs > TAG_MS && seitErfolgMs < TAG_MS + RESERVE_MS, "Vorbedingung: der Takt ist vorbei, die Reserve noch nicht");
  return { clock, queue, letzterErfolgMs };
}

test("Herzschlag Tageslauf: solange der heutige Lauf in der Reserve noch läuft, zählt der gestrige Erfolg, auch nachdem pg-boss aufgeräumt hat", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { queue } = await heutigerLaufLaeuftNoch(t);
  t.mock.method(console, "error", () => {});
  assert.deepEqual(await healthz(queue), { status: HTTP_OK, koerper: GESUND });
});

test("Herzschlag Tageslauf: ist der heutige Lauf auch nach Ablauf der Reserve nicht fertig, meldet Healthz ihn", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { clock, queue, letzterErfolgMs } = await heutigerLaufLaeuftNoch(t);
  await clock.setTime(letzterErfolgMs + TAG_MS + RESERVE_MS + 1);
  t.mock.method(console, "error", () => {});
  assert.deepEqual(await healthz(queue), { status: HTTP_OK, koerper: { ...GESUND, zeitplaeneUeberfaellig: 1 } });
});
