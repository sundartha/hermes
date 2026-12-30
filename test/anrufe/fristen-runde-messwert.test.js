import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { test } from "node:test";

import { starteFristenTakt } from "../../src/anrufe/eingang.ts";
import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { halteDatenbankAn } from "../gemeinsam/datenbank-stoerung.js";
import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { exporteAbJetzt, messwerte, startEmpfaenger, wert } from "../gemeinsam/otlp-empfaenger.js";
import { starteHermesAufTestdatenbank, warteBis } from "../pg-helpers.js";

const GRENZE = { timeout: 120_000 };
const KENNZAHL = "hermes.deadline.round.max";
const NUR_VON_HAND_MS = 3_600_000;
const KURZ_MS = 40;
const MITTEL_MS = 1_500;
const LANG_MS = 21_000;
const HAENGT_MS = 1_000;
const FRISTEN_LESEN = Object.freeze({ tabelle: "anruf_frist", bei: "lesen" });

const naechsteRunde = () => new Promise((erfuellen) => setImmediate(erfuellen));

function macheTakt(uhr) {
  const ereignisse = new EventEmitter();
  let ausloesen;
  let lies = () => [];
  const takt = starteFristenTakt({
    store: { faelligeFristen: async ({ art }) => (art === "geld" ? lies() : []), getCall: () => null, attachActiveCall: async () => null },
    beende: async () => {},
    minuten: { erschoepft: async () => false, beende: async () => {} },
    nachholen: async () => ereignisse.emit("letzterSchritt"),
    limitJeMandant: 5,
    leaseMs: 15_000,
    taktMs: 15_000,
    uhr: {
      setzeTakt: (aufgabe) => {
        ausloesen = aufgabe;
        return { unref: () => {} };
      },
      loescheTakt: () => {},
    },
  });

  async function beginneRunde({ ergebnis = [] } = {}) {
    let freigeben;
    const tor = new Promise((erfuellen) => {
      freigeben = erfuellen;
    });
    const gelesen = new Promise((erfuellen) => {
      lies = () => {
        erfuellen();
        return tor;
      };
    });
    const letzterSchritt = once(ereignisse, "letzterSchritt");
    ausloesen();
    await gelesen;
    return {
      async beende() {
        freigeben(ergebnis);
        await letzterSchritt;
        await naechsteRunde();
      },
    };
  }

  async function runde(dauerMs, optionen) {
    const laufend = await beginneRunde(optionen);
    uhr.vor(dauerMs);
    await laufend.beende();
  }

  return { beginneRunde, runde, stoppen: takt.stoppen };
}

async function mitMessung(t, lauf) {
  let jetztMs = 5_000;
  t.mock.method(performance, "now", () => jetztMs);
  const uhr = {
    vor: (ms) => {
      jetztMs += ms;
    },
  };
  const empfaenger = await startEmpfaenger();
  const telemetrie = await starteTelemetrie({ url: empfaenger.url, token: OTLP_MESSWERTE_TOKEN, intervallMs: NUR_VON_HAND_MS });
  const takt = macheTakt(uhr);
  async function gesendet() {
    await telemetrie.spuele();
    return messwerte(empfaenger.exporte.at(-1))[KENNZAHL];
  }
  async function sende() {
    const messwert = await gesendet();
    assert.ok(messwert, `Hermes sendet ${KENNZAHL} nicht: Die Dauer der Fristen-Runden ist in Grafana unsichtbar`);
    assert.equal(messwert.einheit, "ms");
    assert.equal(messwert.punkte.length, 1);
    return wert(messwert.punkte);
  }
  try {
    await lauf({ takt, gesendet, sende, uhr });
  } finally {
    takt.stoppen();
    await telemetrie.stoppe();
    await empfaenger.stop();
  }
}

test("Fristen-Runde: vor der ersten Runde sendet Hermes keinen Messwert, danach die Dauer der ersten Runde", GRENZE, async (t) => {
  await mitMessung(t, async ({ takt, gesendet, sende }) => {
    assert.equal(await gesendet(), undefined, "Es lief noch keine Runde: Ein Messwert sähe in Grafana aus wie eine gemessene Runde");
    await takt.runde(MITTEL_MS);
    assert.equal(await sende(), MITTEL_MS, "Dauer der ersten Runde");
  });
});

test("Fristen-Runde: gesendet wird die längste Runde seit dem letzten Senden, nicht die letzte und nicht die Summe", GRENZE, async (t) => {
  await mitMessung(t, async ({ takt, sende, uhr }) => {
    await takt.runde(KURZ_MS);
    await takt.runde(LANG_MS);
    uhr.vor(LANG_MS);
    await takt.runde(MITTEL_MS);
    assert.equal(await sende(), LANG_MS, "längste von drei Runden");
    await takt.runde(MITTEL_MS);
    assert.equal(await sende(), MITTEL_MS, "einzige Runde seit dem letzten Senden");
  });
});

test("Fristen-Runde: eine noch laufende Runde zählt beim Senden mit ihrer bisherigen Dauer und am Ende mit der ganzen", GRENZE, async (t) => {
  await mitMessung(t, async ({ takt, sende, uhr }) => {
    const haengende = await takt.beginneRunde();
    uhr.vor(MITTEL_MS);
    assert.equal(await sende(), MITTEL_MS, "erstes Senden, die Runde läuft noch");
    uhr.vor(LANG_MS);
    assert.equal(await sende(), MITTEL_MS + LANG_MS, "zweites Senden, die Runde läuft immer noch");
    uhr.vor(KURZ_MS);
    await haengende.beende();
    uhr.vor(LANG_MS);
    assert.equal(await sende(), MITTEL_MS + LANG_MS + KURZ_MS, "die Runde ist inzwischen beendet");
  });
});

test("Fristen-Runde: läuft beim Senden eine kurze Runde, bleibt die längere beendete der Messwert", GRENZE, async (t) => {
  await mitMessung(t, async ({ takt, sende, uhr }) => {
    await takt.runde(LANG_MS);
    const laufende = await takt.beginneRunde();
    uhr.vor(KURZ_MS);
    assert.equal(await sende(), LANG_MS);
    await laufende.beende();
  });
});

test("Fristen-Runde: auch eine Runde, die mit Fehler endet, zählt, und der nächste Takt läuft und wird gemessen", GRENZE, async (t) => {
  const zeilen = [];
  t.mock.method(console, "error", (...teile) => zeilen.push(teile.join(" ")));
  const unlesbar = {
    map: () => {
      throw new Error("kaputt");
    },
  };
  await mitMessung(t, async ({ takt, sende, uhr }) => {
    await takt.runde(LANG_MS, { ergebnis: unlesbar });
    assert.deepEqual(zeilen, ["[fristen] Takt abgebrochen: Error: kaputt"], "Vorbedingung: die Runde ist gescheitert");
    uhr.vor(MITTEL_MS);
    assert.equal(await sende(), LANG_MS, "Dauer der gescheiterten Runde");
    await takt.runde(MITTEL_MS);
    assert.equal(await sende(), MITTEL_MS, "Dauer der Runde nach der gescheiterten");
  });
});

test("Fristen-Runde: am laufenden Hermes steigt der Messwert, solange die Datenbank beim Lesen der Fristen hängt, und fällt danach wieder", GRENZE, async (t) => {
  const empfaenger = await startEmpfaenger();
  let srv;
  try {
    srv = await starteHermesAufTestdatenbank({
      env: { FRISTEN_TAKT_MS: "100", METRIKEN_OTLP_URL: empfaenger.url, METRIKEN_OTLP_TOKEN: OTLP_MESSWERTE_TOKEN, METRIKEN_INTERVALL_MS: "50" },
    });
    const neuerExport = (pruefung) => {
      const danachErfasste = exporteAbJetzt(empfaenger);
      return warteBis(t, { quellen: [empfaenger.ereignisse], kind: srv.child, ausgabe: () => srv.stdout }, () => danachErfasste().map(messwerte).find(pruefung));
    };
    const lesen = await halteDatenbankAn(t, srv, FRISTEN_LESEN);
    await lesen.erreicht(t);
    const beimHaengen = await neuerExport(() => true);
    assert.equal(beimHaengen[KENNZAHL]?.einheit, "ms", `Hermes sendet ${KENNZAHL} nicht, während eine Fristen-Runde hängt`);
    await neuerExport(({ [KENNZAHL]: messwert }) => messwert && wert(messwert.punkte) >= HAENGT_MS);
    await lesen.beheben();
    await neuerExport(({ [KENNZAHL]: messwert }) => messwert && wert(messwert.punkte) < HAENGT_MS);
  } finally {
    await srv?.stop();
    await empfaenger.stop();
  }
});
