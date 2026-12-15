import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { starteFristenTakt } from "../../src/telephony/fristen-lauf.ts";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const LIMIT = 5;
const LEASE_MS = 9000;

function aufbau({ abfrageLesen, aenderungen = new EventEmitter() }) {
  const geholt = [];
  const store = {
    faelligeFristen: async ({ art }) => {
      geholt.push(art);
      aenderungen.emit("aenderung");
      if (art === "abfrage") return abfrageLesen();
      return [];
    },
    getCall: () => null,
    attachActiveCall: async () => null,
    setzeGeldFrist: async () => {},
    setzeReserveFrist: async () => {},
    setzeUebergabeFrist: async () => {},
  };
  const uhr = {
    gesetzt: [],
    setzeTakt(aufgabe, ms) {
      const handle = { aufgabe, ms, unref: () => {} };
      uhr.gesetzt.push(handle);
      return handle;
    },
    loescheTakt: () => {},
  };
  const geld = { intervalMs: 1000, jetzt: () => 0, blockingAxisFor: async () => false, beende: async () => {} };
  const start = () =>
    starteFristenTakt({
      store,
      beende: async () => {},
      limitJeMandant: LIMIT,
      leaseMs: LEASE_MS,
      taktMs: 1000,
      uhr,
      geld,
      reserve: { freigeben: async () => {} },
      abfrage: { pollen: async () => {} },
      uebergabe: { umleiten: async () => {} },
    });
  const tickVorNaechstemTakt = async () => {
    uhr.gesetzt[0].aufgabe();
    for (let i = 0; i < 20; i += 1) await new Promise((erfuellen) => setImmediate(erfuellen));
  };
  const letzterTick = async (t, bedingung) => {
    uhr.gesetzt[0].aufgabe();
    await warteBis(t, { quellen: [aenderungen] }, bedingung);
  };
  return { geholt, start, tickVorNaechstemTakt, letzterTick };
}

test("Abfrage-Runde haengt: im naechsten Takt laufen Hoechstdauer-, Geld-, Reserve- und Uebergabe-Runde trotzdem", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { geholt, start, tickVorNaechstemTakt, letzterTick } = aufbau({ abfrageLesen: () => new Promise(() => {}) });
  start();
  await tickVorNaechstemTakt();
  await letzterTick(t, () => geholt.length >= 10);
  assert.deepEqual(geholt, [
    "hoechstdauer", "geld", "reserve", "abfrage", "uebergabe",
    "hoechstdauer", "geld", "reserve", "abfrage", "uebergabe",
  ]);
});

test("Abfrage-Runde scheitert: der Fehler steht im Log und die anderen Runden laufen weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  const zeilen = [];
  const aenderungen = new EventEmitter();
  t.mock.method(console, "error", (...teile) => {
    zeilen.push(teile.join(" "));
    aenderungen.emit("aenderung");
  });
  const { geholt, start, letzterTick } = aufbau({
    aenderungen,
    abfrageLesen: () => {
      throw new Error("db weg");
    },
  });
  start();
  await letzterTick(t, () => geholt.includes("uebergabe") && zeilen.some((zeile) => zeile.startsWith("[fristen] Takt: faellige Fristen lesen fehlgeschlagen: db weg")));
  assert.ok(geholt.includes("uebergabe"));
  assert.ok(zeilen.some((zeile) => zeile.startsWith("[fristen] Takt: faellige Fristen lesen fehlgeschlagen: db weg")));
});

test("Abfrage-Runde bricht unerwartet ab: der Abbruch steht im Log, die anderen Runden laufen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const zeilen = [];
  const aenderungen = new EventEmitter();
  t.mock.method(console, "error", (...teile) => {
    zeilen.push(teile.join(" "));
    aenderungen.emit("aenderung");
  });
  const { geholt, start, letzterTick } = aufbau({
    aenderungen,
    abfrageLesen: () => ({
      map: () => {
        throw new Error("kaputt");
      },
    }),
  });
  start();
  await letzterTick(t, () => geholt.includes("uebergabe") && zeilen.some((zeile) => zeile.startsWith("[fristen] Abfrage-Runde abgebrochen")));
  assert.ok(geholt.includes("uebergabe"));
  assert.deepEqual(
    zeilen.filter((zeile) => zeile.startsWith("[fristen]")),
    ["[fristen] Abfrage-Runde abgebrochen: Error: kaputt"],
  );
});
