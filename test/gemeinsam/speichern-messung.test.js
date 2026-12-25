import assert from "node:assert/strict";
import { after, mock, test } from "node:test";

import { BOOTSTRAP_TENANT_ID, makePgTestStore } from "../pg-helpers.js";
import { messwerte, startEmpfaenger } from "./otlp-empfaenger.js";
import { ohneZuWarten } from "./speicher-mit-haltestellen.js";
import { starteTelemetrie } from "../../src/utils/telemetrie.ts";
import { OTLP_MESSWERTE_TOKEN as TOKEN } from "./erfundene-geheimnisse.js";

const DAUER = "hermes.store.save.duration";
const FEHLER = "hermes.store.save.failed";
const VERZOEGERUNG_MS = 120;
const OBERGRENZE_S = 5;
const MS_JE_S = 1000;
const SPEICHERUNGEN = 3;
const ZEITGRENZE = { timeout: 120_000 };

const metrikenVon = (export_) => export_.resourceMetrics.flatMap((r) => r.scopeMetrics).flatMap((s) => s.metrics);
const histogramme = (export_, name) => metrikenVon(export_).filter((m) => m.name === name && m.histogram);
const summen = (export_, name) => metrikenVon(export_).filter((m) => m.name === name && m.sum);
const histogrammPunkte = (export_, name) => histogramme(export_, name).flatMap((m) => m.histogram.dataPoints);
const summenPunkte = (export_, name) => summen(export_, name).flatMap((m) => m.sum.dataPoints);
const zahl = (punkt) => Number(punkt.asInt ?? punkt.asDouble);
const setzeVerbindung = (runner, verbindung) => Object.assign(runner, { withClient: verbindung });
const wirfFehler = (text) => async () => {
  throw new Error(text);
};

const ZIEL = "+4915112340041";
const INHALT = "Donnerstag um zehn";

async function speicherMitAnruf() {
  const { store, runner } = await makePgTestStore();
  const neuerAnruf = async () => {
    const { id } = store.createCall({ direction: "outbound", from: "+4930555000441", to: ZIEL, goal: "Termin", tenantId: BOOTSTRAP_TENANT_ID, provider: "telnyx" });
    await store.persistCall(id);
    return id;
  };
  const callId = await neuerAnruf();
  return { store, runner, callId, neuerAnruf, schreibe: (id = callId) => store.recordFailureReason(id, "kein-anschluss") };
}

async function mitMessung(lauf) {
  const empfaenger = await startEmpfaenger();
  const meldungen = mock.method(console, "warn", () => {});
  const fehlerLog = mock.method(console, "error", () => {});
  const speicher = await speicherMitAnruf();
  const telemetrie = await starteTelemetrie({ url: empfaenger.url, token: TOKEN, intervallMs: 60_000 });
  try {
    return await lauf({ ...speicher, empfaenger, telemetrie, fehlerLog });
  } finally {
    try {
      await telemetrie.stoppe();
    } finally {
      try {
        await empfaenger.stop();
      } finally {
        meldungen.mock.restore();
        fehlerLog.mock.restore();
      }
    }
  }
}

async function letzterExport({ telemetrie, empfaenger }) {
  await telemetrie.spuele();
  return empfaenger.exporte.at(-1) ?? { resourceMetrics: [] };
}

let versatzMs = 0;
let uhrGestellt = false;

function stelleUhrVor(ms) {
  if (!uhrGestellt) {
    const echt = performance.now.bind(performance);
    mock.method(performance, "now", () => echt() + versatzMs);
    uhrGestellt = true;
  }
  versatzMs += ms;
}

after(() => mock.restoreAll());

function verzoegere(runner, ms) {
  const echt = runner.withClient;
  setzeVerbindung(runner, async (arbeit) => {
    stelleUhrVor(ms);
    return echt(arbeit);
  });
}

test("Speichern-Messung 1: gelungene Speicherungen stehen als Histogramm in Sekunden ohne Label im Export", async () => {
  await mitMessung(async (umgebung) => {
    const { schreibe, runner } = umgebung;
    verzoegere(runner, VERZOEGERUNG_MS);
    for (let i = 0; i < SPEICHERUNGEN; i += 1) await schreibe();
    const export_ = await letzterExport(umgebung);
    const [metrik, weitere] = histogramme(export_, DAUER);
    assert.ok(metrik, "Schreibvorgänge zu einem Anruf werden nicht gemessen");
    assert.equal(weitere, undefined);
    assert.equal(metrik.unit, "s");
    assert.equal(metrik.histogram.dataPoints.length, 1);
    const punkt = metrik.histogram.dataPoints[0];
    assert.deepEqual(punkt.attributes, []);
    assert.equal(Number(punkt.count), SPEICHERUNGEN);
    assert.ok(punkt.sum >= (SPEICHERUNGEN * VERZOEGERUNG_MS) / MS_JE_S / 2, `Summe ${punkt.sum}`);
    assert.ok(punkt.sum < OBERGRENZE_S, `Summe ${punkt.sum}`);
    assert.deepEqual(summen(export_, FEHLER), []);
  });
});

test("Speichern-Messung 2: ein fehlgeschlagenes Speichern zaehlt 1 ohne Label, geht in die Dauer ein und der Fehler bleibt", async () => {
  await mitMessung(async (umgebung) => {
    const { schreibe, runner } = umgebung;
    setzeVerbindung(runner, wirfFehler("Verbindung weg"));
    await assert.rejects(schreibe(), { message: "Verbindung weg" });
    const export_ = await letzterExport(umgebung);
    const zaehler = summenPunkte(export_, FEHLER);
    assert.equal(zaehler.length, 1, "der gescheiterte Schreibvorgang fehlt im Zähler des Alarms");
    assert.equal(zahl(zaehler[0]), 1);
    assert.deepEqual(zaehler[0].attributes, []);
    const dauer = histogrammPunkte(export_, DAUER);
    assert.equal(dauer.length, 1);
    assert.equal(Number(dauer[0].count), 1);
    assert.deepEqual(dauer[0].attributes, []);
  });
});

test("Speichern-Messung 3: gelungene und fehlgeschlagene Speicherungen zaehlen zusammen in der Dauer, der Fehlerzaehler nur die fehlgeschlagene", async () => {
  await mitMessung(async (umgebung) => {
    const { schreibe, runner } = umgebung;
    const echt = runner.withClient;
    await schreibe();
    setzeVerbindung(runner, wirfFehler("kaputt"));
    await assert.rejects(schreibe(), { message: "kaputt" });
    setzeVerbindung(runner, echt);
    await schreibe();
    const export_ = await letzterExport(umgebung);
    assert.deepEqual(histogrammPunkte(export_, DAUER).map((punkt) => Number(punkt.count)), [SPEICHERUNGEN]);
    assert.deepEqual(summenPunkte(export_, FEHLER).map(zahl), [1]);
  });
});

test("Speichern-Messung 4: der Export enthaelt weder Nummer, Kennung noch Inhalt", async () => {
  await mitMessung(async (umgebung) => {
    await umgebung.schreibe();
    const export_ = await letzterExport(umgebung);
    const gemessen = [...histogramme(export_, DAUER), ...summen(export_, FEHLER)];
    assert.ok(gemessen.length >= 1);
    const text = JSON.stringify(gemessen);
    assert.ok(!/\+\d{6,}|call_|tenant|user/i.test(text), text);
    assert.deepEqual(Object.keys(messwerte(export_)).filter((n) => n.startsWith("hermes.store")), []);
  });
});

async function werfendeInstrumente() {
  const { MeterProvider } = await import("@opentelemetry/sdk-metrics");
  const messer = new MeterProvider().getMeter("probe");
  const werfen = () => {
    throw new Error("Messung kaputt");
  };
  return [
    mock.method(Object.getPrototypeOf(messer.createHistogram("probe.h")), "record", werfen),
    mock.method(Object.getPrototypeOf(messer.createCounter("probe.c")), "add", werfen),
  ];
}

const speichernWarnungen = (meldungen) =>
  meldungen.mock.calls.filter((a) => String(a.arguments[0]).includes("speichern fehlgeschlagen"));

test("Speichern-Messung 5: eine werfende Messung aendert Ergebnis und Fehler des Speicherns nicht", async () => {
  const instrumente = await werfendeInstrumente();
  try {
    await mitMessung(async (umgebung) => {
      const warnungen = mock.method(console, "warn", () => {});
      const aufrufe = [];
      const { schreibe, runner } = umgebung;
      const echt = runner.withClient;
      setzeVerbindung(runner, (arbeit) => {
        aufrufe.push("schreiben");
        return echt(arbeit);
      });
      await schreibe();
      assert.deepEqual(aufrufe, ["schreiben"]);
      assert.equal(speichernWarnungen(warnungen).length, 1);
      setzeVerbindung(runner, wirfFehler("Schreiben kaputt"));
      await assert.rejects(schreibe(), { message: "Schreiben kaputt" });
      assert.equal(speichernWarnungen(warnungen).length, 2);
      warnungen.mock.restore();
    });
  } finally {
    instrumente.forEach((i) => i.mock.restore());
  }
});

test("Speichern-Messung 6: ohne Telemetrie laeuft das Speichern unveraendert und misst nichts", async () => {
  const instrumente = await werfendeInstrumente();
  const warnungen = mock.method(console, "warn", () => {});
  try {
    const { schreibe, runner } = await speicherMitAnruf();
    await schreibe();
    setzeVerbindung(runner, wirfFehler("ohne Messung"));
    await assert.rejects(schreibe(), { message: "ohne Messung" });
    assert.equal(speichernWarnungen(warnungen).length, 0);
  } finally {
    instrumente.forEach((i) => i.mock.restore());
    warnungen.mock.restore();
  }
});

function haengenderErsterZugriff(runner) {
  const echt = runner.withClient;
  const angekommen = Promise.withResolvers();
  const weiter = Promise.withResolvers();
  setzeVerbindung(runner, async (arbeit) => {
    setzeVerbindung(runner, echt);
    angekommen.resolve();
    await weiter.promise;
    return echt(arbeit);
  });
  return { angekommen: angekommen.promise, weiter: weiter.resolve };
}

test("Speichern-Messung 7: wartet ein Schreibvorgang auf den vorigen desselben Anrufs, zählt das Warten nicht zu seiner Dauer", async () => {
  await mitMessung(async (umgebung) => {
    const { schreibe, runner } = umgebung;
    const halt = haengenderErsterZugriff(runner);
    const erster = schreibe();
    await halt.angekommen;
    const zweiter = schreibe();
    stelleUhrVor(2 * MS_JE_S);
    halt.weiter();
    await Promise.all([erster, zweiter]);
    const [punkt] = histogrammPunkte(await letzterExport(umgebung), DAUER);
    assert.equal(Number(punkt?.count ?? 0), 2, "beide Schreibvorgänge sind gemessen");
    assert.ok(punkt.sum >= 2 && punkt.sum < 3, `nur der erste Vorgang hat zwei Sekunden geschrieben, gemessen sind ${punkt.sum} s`);
  });
});

test("Speichern-Messung 8: jeder gescheiterte Schreibvorgang zählt für den Alarm genau einmal, auch neben gelungenen anderer Anrufe", ZEITGRENZE, async () => {
  await mitMessung(async (umgebung) => {
    const { schreibe, neuerAnruf, runner } = umgebung;
    const anderer = await neuerAnruf();
    const halt = haengenderErsterZugriff(runner);
    const gelungen = schreibe();
    await halt.angekommen;
    setzeVerbindung(runner, wirfFehler("kurz weg"));
    try {
      await assert.rejects(ohneZuWarten(schreibe(anderer), "Der Schreibvorgang wartet auf einen fremden Anruf"), { message: "kurz weg" });
    } finally {
      halt.weiter();
      await gelungen;
    }
    assert.deepEqual(summenPunkte(await letzterExport(umgebung), FEHLER).map(zahl), [1]);
  });
});

const ZEILE_FUER_DIE_BEREITSCHAFT = "[pg] Schreiben zu einem Anruf fehlgeschlagen";

test("Speichern-Messung 9: scheitert ein Schreibvorgang, steht die Zeile im Protokoll, nach der die Bereitschaft beim Alarm sucht, ohne Nummer und Inhalt", async () => {
  await mitMessung(async (umgebung) => {
    const { schreibe, runner, fehlerLog } = umgebung;
    setzeVerbindung(runner, wirfFehler(`Zeile abgelehnt: ${ZIEL} ${INHALT}`));
    await assert.rejects(schreibe());
    const zeilen = fehlerLog.mock.calls.map((aufruf) => aufruf.arguments.join(" "));
    assert.ok(zeilen.some((zeile) => zeile.includes(ZEILE_FUER_DIE_BEREITSCHAFT)), `"${ZEILE_FUER_DIE_BEREITSCHAFT}" steht nicht im Protokoll:\n${zeilen.join("\n")}`);
    assert.deepEqual(zeilen.filter((zeile) => zeile.includes(ZIEL) || zeile.includes(INHALT)), []);
  });
});
