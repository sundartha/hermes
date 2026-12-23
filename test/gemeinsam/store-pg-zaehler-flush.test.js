import { test } from "node:test";
import assert from "node:assert/strict";
import { makePgTestStore, makePgStore } from "../pg-helpers.js";

const NOW_ISO = "2026-11-08T10:00:00.000Z";
const KEIN_ZYKLUS_DATUM = "kein-datum";
const PLATFORM_CHARS = 238;

async function mitFlushZaehler() {
  const { store, runner } = await makePgTestStore();
  await store.drainFlushes();
  const echt = runner.withClient.bind(runner);
  const zaehler = {
    aufrufe: 0,
    zuruecksetzen() {
      this.aufrufe = 0;
    },
  };
  runner.withClient = (arbeit) => {
    zaehler.aufrufe += 1;
    return echt(arbeit);
  };
  return { store, runner, zaehler };
}

async function neuGeoeffnet(runner) {
  const geoeffnet = makePgStore(runner);
  await geoeffnet.init();
  return geoeffnet;
}

async function flushesDurch(store, zaehler, aktion) {
  await store.drainFlushes();
  zaehler.zuruecksetzen();
  const ergebnis = aktion();
  await store.drainFlushes();
  return { ergebnis, flushes: zaehler.aufrufe };
}

test("recordTtsCharacters persistiert Plattform-Zeichen und Zyklusschluessel ueber einen Neustart", async () => {
  const { store, runner } = await mitFlushZaehler();
  store.recordTtsCharacters(PLATFORM_CHARS, NOW_ISO);
  await store.drainFlushes();

  const geoeffnet = await neuGeoeffnet(runner);
  assert.equal((await geoeffnet.platformTtsUsageView(NOW_ISO)).characters, PLATFORM_CHARS);
});

test("recordTtsCharacters ohne Zyklusschluessel flusht nicht", async () => {
  const { store, zaehler } = await mitFlushZaehler();
  const { flushes } = await flushesDurch(store, zaehler, () =>
    store.recordTtsCharacters(PLATFORM_CHARS, KEIN_ZYKLUS_DATUM),
  );
  assert.equal(flushes, 0);
});

test("drainFlushes wartet, bis eine laufende Zeichenbuchung in der Datenbank steht", async () => {
  const { store, runner, db } = await makePgTestStore();
  await store.drainFlushes();
  const echt = runner.withClient.bind(runner);
  let freigeben;
  const sperre = new Promise((resolve) => {
    freigeben = resolve;
  });
  runner.withClient = (arbeit) => sperre.then(() => echt(arbeit));

  const buchung = store.recordTtsCharacters(PLATFORM_CHARS, NOW_ISO);
  let fertig = false;
  const abgewartet = store.drainFlushes().then(() => {
    fertig = true;
  });
  for (let runde = 0; runde < 5; runde += 1) await new Promise(setImmediate);
  assert.equal(fertig, false, "drainFlushes darf nicht vor der Zeichenbuchung zurueckkehren");

  freigeben();
  await abgewartet;
  const { rows } = await db.query(
    "SELECT characters, kostenstelle_zeichen FROM platform_tts_usage WHERE id = 1",
  );
  assert.equal(Number(rows[0].characters), PLATFORM_CHARS);
  assert.equal(Number(rows[0].kostenstelle_zeichen), PLATFORM_CHARS);
  await buchung;
});
