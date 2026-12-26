import { test } from "node:test";
import assert from "node:assert/strict";
import { neueUhr, pgBossUmgebung, wackeligeWarteschlange } from "../gemeinsam/pgboss-umgebung.js";
import { config } from "../../src/config.ts";
import { createQueue } from "../../src/nummern/eingang.ts";
import { makeConfigOverrides } from "../helpers.js";

const { withConfigOverrides } = makeConfigOverrides(config);

const NAME = "aufbewahrung";
const MINUTE_MS = 60_000;
const TAKT_MS = 15 * MINUTE_MS;
const FRIST_MS = TAKT_MS + 15 * MINUTE_MS;
const MERKDAUER_MS = MINUTE_MS;
const START_MS = Date.UTC(2026, 10, 1, 8, 5);
const ZEITPLAN_JOB = `zeitplan_${NAME}`;

async function letzterAbschluss(db) {
  const { rows } = await db.abfragen("SELECT max(completed_on) AS zuletzt FROM pgboss.job WHERE name = $1 AND state = 'completed'", [ZEITPLAN_JOB]);
  assert.ok(rows[0].zuletzt, "ein erfolgreicher Lauf des Takts ist abgeschlossen");
  return new Date(rows[0].zuletzt).getTime();
}

async function ersterLauf(t, lauf) {
  const clock = neueUhr();
  const umgebung = await pgBossUmgebung(t, { clock });
  await clock.setTime(START_MS);
  await umgebung.queue.plane(NAME, TAKT_MS, lauf);
  await clock.tick(11 * MINUTE_MS);
  await clock.tick(MINUTE_MS);
  return { clock, ...umgebung };
}

test("Herzschlag-1: nach erfolgreichem Lauf ist der Takt bis Takt plus Reserve nach dem Lauf nicht überfällig, eine Minute später schon", async (t) => {
  const { clock, queue, db } = await ersterLauf(t, async () => undefined);
  const abschluss = await letzterAbschluss(db);
  await clock.setTime(abschluss + FRIST_MS);
  assert.deepEqual(await queue.ueberfaellige(), []);
  await clock.setTime(abschluss + FRIST_MS + MERKDAUER_MS);
  assert.deepEqual(await queue.ueberfaellige(), [NAME]);
});

test("Herzschlag-7: bei mehreren erfolgreichen Läufen zählt der letzte", async (t) => {
  const { clock, queue, db } = await ersterLauf(t, async () => undefined);
  const ersterAbschluss = await letzterAbschluss(db);
  await clock.tick(15 * MINUTE_MS);
  await clock.tick(15 * MINUTE_MS);
  const letzterLauf = await letzterAbschluss(db);
  assert.ok(letzterLauf > ersterAbschluss + TAKT_MS, "der letzte Lauf ist der dritte, mehr als einen Takt nach dem ersten");
  await clock.setTime(letzterLauf + FRIST_MS);
  assert.deepEqual(await queue.ueberfaellige(), []);
  await clock.setTime(letzterLauf + FRIST_MS + MERKDAUER_MS);
  assert.deepEqual(await queue.ueberfaellige(), [NAME]);
});

test("Herzschlag-2: schlägt der Lauf fehl, setzt er keinen Herzschlag und der Takt wird nach der Frist ab Anmeldung überfällig", async (t) => {
  const { clock, queue } = await ersterLauf(t, async () => {
    throw new Error("Lauf gescheitert");
  });
  await clock.setTime(START_MS + FRIST_MS);
  assert.deepEqual(await queue.ueberfaellige(), []);
  await clock.setTime(START_MS + FRIST_MS + MERKDAUER_MS);
  assert.deepEqual(await queue.ueberfaellige(), [NAME]);
});

test("Herzschlag-3: ein Lauf, der auf der anderen Instanz erfolgreich war, zählt für beide Instanzen", async (t) => {
  const clock = neueUhr();
  const { queue, weitereQueue, db } = await pgBossUmgebung(t, { clock });
  const andere = weitereQueue();
  await clock.setTime(START_MS);
  await queue.plane(NAME, TAKT_MS, async () => undefined);
  await andere.plane(NAME, TAKT_MS, async () => undefined);
  await clock.tick(11 * MINUTE_MS);
  await clock.tick(MINUTE_MS);
  await clock.setTime((await letzterAbschluss(db)) + FRIST_MS);
  assert.deepEqual(await queue.ueberfaellige(), []);
  assert.deepEqual(await andere.ueberfaellige(), []);
});

test("Herzschlag-4: ohne Anmeldung gibt es nichts, das überfällig sein kann", async (t) => {
  const { queue } = await pgBossUmgebung(t, { clock: neueUhr() });
  assert.deepEqual(await queue.ueberfaellige(), []);
});

test("Herzschlag-5: ist pg-boss nicht erreichbar, läuft kein Ersatz im Prozess und der Takt gilt als überfällig", async (t) => {
  const { queue, zustand } = await wackeligeWarteschlange(t);
  let laeufe = 0;
  const lauf = () => laeufe++;
  await assert.rejects(queue.plane(NAME, TAKT_MS, lauf));
  zustand.ausfall = false;
  await queue.plane(NAME, TAKT_MS, lauf);
  zustand.ausfall = true;
  assert.deepEqual(await queue.ueberfaellige(), [NAME]);
  assert.equal(laeufe, 0);
});

test("Herzschlag-6: mit memory setzt nur ein erfolgreich beendeter Lauf den Herzschlag", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: START_MS });
  const queue = withConfigOverrides({ queueBackend: "memory" }, () => createQueue());
  let haengt = false;
  await queue.plane(NAME, TAKT_MS, () => (haengt ? new Promise(() => {}) : undefined));
  t.mock.timers.tick(TAKT_MS);
  await Promise.resolve();
  await Promise.resolve();
  haengt = true;
  t.mock.timers.tick(FRIST_MS);
  assert.deepEqual(await queue.ueberfaellige(), []);
  t.mock.timers.tick(1);
  assert.deepEqual(await queue.ueberfaellige(), [NAME]);
});
