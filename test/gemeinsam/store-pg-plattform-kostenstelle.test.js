import { test } from "node:test";
import assert from "node:assert/strict";
import { makePgTestStore, makePgStore } from "../pg-helpers.js";

const PLATFORM_TTS_TENANT = "platform:play-tts";
const ERSTE_ZEICHEN = 238;
const WEITERE_ZEICHEN = 100;
const SINGLETON_ID = 1;

async function neuGeoeffnet(runner) {
  const geoeffnet = makePgStore(runner);
  await geoeffnet.init();
  return geoeffnet;
}

async function mitGebuchtenZeichen() {
  const { store, db, runner } = await makePgTestStore();
  await store.recordTtsCharacters(ERSTE_ZEICHEN);
  return { store, db, runner };
}

async function kostenstelleZeichen(db) {
  const ergebnis = await db.query(`SELECT kostenstelle_zeichen FROM platform_tts_usage WHERE id = $1`, [
    SINGLETON_ID,
  ]);
  return Number(ergebnis.rows[0].kostenstelle_zeichen);
}

async function zaehlen(db, tabelle, spalte) {
  const ergebnis = await db.query(`SELECT count(*)::int AS n FROM ${tabelle} WHERE ${spalte} = $1`, [
    PLATFORM_TTS_TENANT,
  ]);
  return ergebnis.rows[0].n;
}

test("Kostenstelle platform:play-tts behaelt ihre Zeichen ueber einen Neustart", async () => {
  const { runner, db } = await mitGebuchtenZeichen();

  await neuGeoeffnet(runner);

  assert.equal(await kostenstelleZeichen(db), ERSTE_ZEICHEN);
});

test("Kostenstelle platform:play-tts wird nach dem Neustart fortgeschrieben, nicht ueberschrieben", async () => {
  const { runner, db } = await mitGebuchtenZeichen();
  const geoeffnet = await neuGeoeffnet(runner);

  await geoeffnet.recordTtsCharacters(WEITERE_ZEICHEN);
  await neuGeoeffnet(runner);

  assert.equal(await kostenstelleZeichen(db), ERSTE_ZEICHEN + WEITERE_ZEICHEN);
});

test("Kostenstelle platform:play-tts legt keinen Schein-Mandanten an und belastet keinen Kunden", async () => {
  const { store, db } = await makePgTestStore();
  const verbrauch = async () => [
    (await db.query("SELECT * FROM usage ORDER BY tenant_id")).rows,
    (await db.query("SELECT * FROM usage_event ORDER BY id")).rows,
  ];
  const vorher = await verbrauch();

  await store.recordTtsCharacters(ERSTE_ZEICHEN);

  assert.equal(await zaehlen(db, "tenant", "id"), 0);
  assert.equal(await kostenstelleZeichen(db), ERSTE_ZEICHEN, "die Zeichen stehen bei der Plattform");
  assert.deepEqual(await verbrauch(), vorher, "weder Verbrauch noch Beleg eines Kunden aendert sich");
});

test("Kostenstelle platform:play-tts steht in platform_tts_usage.kostenstelle_zeichen", async () => {
  const { db } = await mitGebuchtenZeichen();

  const ergebnis = await db.query(`SELECT kostenstelle_zeichen FROM platform_tts_usage WHERE id = $1`, [
    SINGLETON_ID,
  ]);

  assert.equal(Number(ergebnis.rows[0].kostenstelle_zeichen), ERSTE_ZEICHEN);
});
