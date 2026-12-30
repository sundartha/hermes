import { test } from "node:test";
import assert from "node:assert/strict";
import { neueUhr, pgBossUmgebung, pgBossUmgebungAufTestdatenbank } from "../gemeinsam/pgboss-umgebung.js";

const NAME = "plane";
const MINUTE_MS = 60_000;
const STUNDE_MS = 60 * MINUTE_MS;

async function bisNachDemNaechstenTakt(clock) {
  const naechsterTakt = (Math.floor(clock.now() / STUNDE_MS) + 1) * STUNDE_MS;
  await clock.setTime(naechsterTakt - 2 * MINUTE_MS);
  for (let minute = 0; minute < 5; minute++) await clock.tick(MINUTE_MS);
}

function blockierterLauf(t) {
  const zustand = { gestartet: 0 };
  let freigeben;
  const blockiert = new Promise((fertig) => {
    freigeben = fertig;
  });
  t.after(() => freigeben());
  const lauf = async () => {
    zustand.gestartet++;
    await blockiert;
  };
  return { zustand, lauf };
}

async function altbestand({ db, queue }, alteSpalten) {
  await queue.plane(NAME, STUNDE_MS, async () => undefined);
  await queue.stop();
  const { rows } = await db.abfragen(`UPDATE pgboss.queue SET ${alteSpalten} WHERE name = $1 RETURNING name`, [`zeitplan_${NAME}`]);
  assert.equal(rows.length, 1, "die Warteschlange trägt die alte Einstellung");
}

test("trägt die Warteschlange noch die alte Frist von einer Stunde, startet nach dem erneuten Anmelden neben einem längeren Lauf kein zweiter", async (t) => {
  const { zustand, lauf } = blockierterLauf(t);
  const clock = neueUhr();
  const umgebung = await pgBossUmgebung(t, { clock });
  await altbestand(umgebung, "expire_seconds = 3600, heartbeat_seconds = NULL");
  await umgebung.weitereQueue().plane(NAME, STUNDE_MS, lauf);
  await umgebung.weitereQueue().plane(NAME, STUNDE_MS, lauf);
  await bisNachDemNaechstenTakt(clock);
  assert.equal(zustand.gestartet, 1);
  for (let takt = 0; takt < 3; takt++) await bisNachDemNaechstenTakt(clock);
  assert.equal(zustand.gestartet, 1);
});

test("war die Warteschlange noch ohne Herzschlag angelegt und stürzt die Instanz nach dem erneuten Anmelden mitten im Lauf ab, läuft der nächste Takt auf der anderen Instanz statt erst nach 24 Stunden", async (t) => {
  const { zustand, lauf } = blockierterLauf(t);
  const clock = neueUhr();
  const umgebung = await pgBossUmgebungAufTestdatenbank(t, { clock });
  await altbestand(umgebung, "heartbeat_seconds = NULL");
  const { bossOptions } = umgebung.db.queueOptionen;
  const echt = bossOptions.db;
  const absturz = { aus: false };
  const sterbendeDb = {
    ...echt,
    executeSql: (...argumente) => (absturz.aus ? Promise.resolve({ rows: [] }) : echt.executeSql(...argumente)),
  };
  await umgebung.weitereQueue({ bossOptions: { ...bossOptions, db: sterbendeDb } }).plane(NAME, STUNDE_MS, lauf);
  await bisNachDemNaechstenTakt(clock);
  assert.equal(zustand.gestartet, 1);
  absturz.aus = true;
  let laeufe = 0;
  await umgebung.weitereQueue().plane(NAME, STUNDE_MS, async () => {
    laeufe++;
  });
  await bisNachDemNaechstenTakt(clock);
  absturz.aus = false;
  assert.equal(zustand.gestartet, 1);
  assert.equal(laeufe, 1);
});
