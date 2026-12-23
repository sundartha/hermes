import { test } from "node:test";
import assert from "node:assert/strict";
import { makePgTestStore, makePgStore, BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";

const NOW_ISO = "2026-11-08T10:00:00.000Z";
const KEIN_ZYKLUS_DATUM = "kein-datum";
const PLATFORM_CHARS = 238;
const TENANT_CHARS = 729;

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

test("recordTenantTtsCharacters persistiert die Mandanten-Zeichen ueber einen Neustart", async () => {
  const { store, runner } = await mitFlushZaehler();
  store.recordTenantTtsCharacters(BOOTSTRAP_TENANT_ID, TENANT_CHARS);
  await store.drainFlushes();

  const geoeffnet = await neuGeoeffnet(runner);
  assert.equal((await geoeffnet.usageOf(BOOTSTRAP_TENANT_ID)).ttsCharacters, TENANT_CHARS);
});

test("recordTenantTtsCharacters mit 0 Zeichen flusht nicht", async () => {
  const { store, zaehler } = await mitFlushZaehler();
  const { flushes } = await flushesDurch(store, zaehler, () =>
    store.recordTenantTtsCharacters(BOOTSTRAP_TENANT_ID, 0),
  );
  assert.equal(flushes, 0);
});

test("recordRelayTtsCharacters persistiert Mandanten- und Plattform-Zeichen ueber einen Neustart", async () => {
  const { store, runner } = await mitFlushZaehler();
  store.recordRelayTtsCharacters(BOOTSTRAP_TENANT_ID, TENANT_CHARS, NOW_ISO);
  await store.drainFlushes();

  const geoeffnet = await neuGeoeffnet(runner);
  assert.equal((await geoeffnet.usageOf(BOOTSTRAP_TENANT_ID)).ttsCharacters, TENANT_CHARS);
  assert.equal((await geoeffnet.platformTtsUsageView(NOW_ISO)).characters, TENANT_CHARS);
});

test("recordRelayTtsCharacters mit 0 Zeichen flusht nicht", async () => {
  const { store, zaehler } = await mitFlushZaehler();
  const { flushes } = await flushesDurch(store, zaehler, () =>
    store.recordRelayTtsCharacters(BOOTSTRAP_TENANT_ID, 0, NOW_ISO),
  );
  assert.equal(flushes, 0);
});
