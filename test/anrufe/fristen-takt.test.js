import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { starteFristenTakt } from "../../src/telephony/fristen-lauf.ts";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const TAKT_MS = 15000;
const LIMIT = 7;
const LEASE_MS = 9000;

function aufbau({ lesen, aenderungen = new EventEmitter() } = {}) {
  const geholt = [];
  const store = {
    faelligeFristen: async (anfrage) => {
      geholt.push(anfrage);
      aenderungen.emit("aenderung");
      return lesen ? lesen() : [];
    },
    getCall: () => null,
    attachActiveCall: async () => null,
  };
  const uhr = {
    gesetzt: [],
    geloescht: [],
    unrefs: 0,
    setzeTakt(aufgabe, ms) {
      const handle = { aufgabe, ms, unref: () => (uhr.unrefs += 1) };
      uhr.gesetzt.push(handle);
      return handle;
    },
    loescheTakt: (handle) => uhr.geloescht.push(handle),
  };
  const start = () =>
    starteFristenTakt({ store, beende: async () => {}, limitJeMandant: LIMIT, leaseMs: LEASE_MS, taktMs: TAKT_MS, uhr });
  const tickVorNaechstemTakt = async () => {
    uhr.gesetzt[0].aufgabe();
    await new Promise((erfuellen) => setImmediate(erfuellen));
  };
  const letzterTick = async (t, bedingung) => {
    uhr.gesetzt[0].aufgabe();
    await warteBis(t, { quellen: [aenderungen] }, bedingung);
  };
  return { geholt, start, uhr, tickVorNaechstemTakt, letzterTick };
}

test("Fristentakt: der Takt laeuft im eingestellten Abstand und liest je Takt einmal mit Limit und Lease", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { geholt, start, uhr, tickVorNaechstemTakt, letzterTick } = aufbau();
  start();
  assert.equal(uhr.gesetzt.length, 1);
  assert.equal(uhr.gesetzt[0].ms, TAKT_MS);
  assert.equal(geholt.length, 0);
  await tickVorNaechstemTakt();
  assert.deepEqual(geholt, [{ art: "hoechstdauer", limitJeMandant: LIMIT, leaseMs: LEASE_MS }]);
  await letzterTick(t, () => geholt.length >= 2);
  assert.equal(geholt.length, 2);
});

test("Fristentakt: der Timer haelt den Prozess nicht am Leben und stoppen loescht genau diesen Timer", () => {
  const { start, uhr } = aufbau();
  const takt = start();
  assert.equal(uhr.unrefs, 1);
  assert.deepEqual(uhr.geloescht, []);
  takt.stoppen();
  assert.deepEqual(uhr.geloescht, [uhr.gesetzt[0]]);
});

test("Fristentakt: ein Takt, der noch laeuft, wird nicht ein zweites Mal gestartet", { timeout: ZEITGRENZE_MS }, async (t) => {
  let freigeben;
  const haelt = new Promise((erfuellen) => {
    freigeben = erfuellen;
  });
  const { geholt, start, tickVorNaechstemTakt, letzterTick } = aufbau({ lesen: () => haelt });
  start();
  await tickVorNaechstemTakt();
  await tickVorNaechstemTakt();
  assert.equal(geholt.length, 1);
  freigeben([]);
  await new Promise((erfuellen) => setImmediate(erfuellen));
  await letzterTick(t, () => geholt.length >= 2);
  assert.equal(geholt.length, 2);
});

test("Fristentakt: scheitert das Lesen, steht der Fehler im Log und der naechste Takt liest wieder", { timeout: ZEITGRENZE_MS }, async (t) => {
  const zeilen = [];
  const aenderungen = new EventEmitter();
  t.mock.method(console, "error", (...teile) => {
    zeilen.push(teile.join(" "));
    aenderungen.emit("aenderung");
  });
  const { geholt, start, tickVorNaechstemTakt, letzterTick } = aufbau({
    aenderungen,
    lesen: () => {
      throw new Error("db nicht erreichbar");
    },
  });
  start();
  await tickVorNaechstemTakt();
  await letzterTick(t, () => geholt.length >= 2 && zeilen.filter((zeile) => zeile.startsWith("[fristen]")).length >= 2);
  assert.equal(geholt.length, 2);
  assert.deepEqual(
    zeilen.filter((zeile) => zeile.startsWith("[fristen]")),
    [
      "[fristen] Takt: faellige Fristen lesen fehlgeschlagen: db nicht erreichbar",
      "[fristen] Takt: faellige Fristen lesen fehlgeschlagen: db nicht erreichbar",
    ],
  );
});

test("Fristentakt: bricht ein Takt unerwartet ab, steht das im Log und der naechste Takt laeuft", { timeout: ZEITGRENZE_MS }, async (t) => {
  const zeilen = [];
  const aenderungen = new EventEmitter();
  t.mock.method(console, "error", (...teile) => {
    zeilen.push(teile.join(" "));
    aenderungen.emit("aenderung");
  });
  let aufrufe = 0;
  const { geholt, start, tickVorNaechstemTakt, letzterTick } = aufbau({
    aenderungen,
    lesen: () => {
      aufrufe += 1;
      if (aufrufe > 1) return [];
      return {
        map: () => {
          throw new Error("kaputt");
        },
      };
    },
  });
  start();
  await tickVorNaechstemTakt();
  await letzterTick(t, () => geholt.length >= 2 && zeilen.some((zeile) => zeile.startsWith("[fristen] Takt abgebrochen")));
  assert.equal(geholt.length, 2);
  assert.deepEqual(
    zeilen.filter((zeile) => zeile.startsWith("[fristen]")),
    ["[fristen] Takt abgebrochen: Error: kaputt"],
  );
});
