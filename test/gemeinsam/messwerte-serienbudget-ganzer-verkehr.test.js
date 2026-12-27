import { test } from "node:test";
import assert from "node:assert/strict";

import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { OTLP_MESSWERTE_TOKEN as TOKEN } from "./erfundene-geheimnisse.js";
import { startEmpfaenger } from "./otlp-empfaenger.js";

const SERIEN_BUDGET_JE_INSTANZ = 150;
const SERIEN_JE_HISTOGRAMM_OHNE_GRENZEN = 3;
const ZEITGRENZE_MS = 120_000;
const FREMDE_PFADE = 40;
const DATENPUNKT_ARTEN = ["histogram", "gauge", "sum"];

const metrikenVon = (export_) => export_.resourceMetrics.flatMap((r) => r.scopeMetrics.flatMap((s) => s.metrics));

function serienJeMetrik(metrik) {
  return DATENPUNKT_ARTEN.reduce((summe, art) => {
    const punkte = metrik[art]?.dataPoints ?? [];
    const jePunkt = art === "histogram" ? (p) => p.explicitBounds.length + SERIEN_JE_HISTOGRAMM_OHNE_GRENZEN : () => 1;
    return summe + punkte.reduce((s, p) => s + jePunkt(p), 0);
  }, 0);
}

const serienGesamt = (export_) => metrikenVon(export_).reduce((summe, m) => summe + serienJeMetrik(m), 0);
const gaugePunkte = (export_) => metrikenVon(export_).flatMap((m) => m.gauge?.dataPoints ?? []);
const histogrammPunkte = (export_) => metrikenVon(export_).flatMap((m) => m.histogram?.dataPoints ?? []);
const anfragenGezaehlt = (export_) => histogrammPunkte(export_).reduce((summe, p) => summe + Number(p.count), 0);

const exportEnthaeltVerkehr = (export_, gesendet) => gaugePunkte(export_).length > 0 && anfragenGezaehlt(export_) >= gesendet;

const exportMit = (...metriken) => ({ resourceMetrics: [{ scopeMetrics: [{ metrics: metriken }] }] });
const histogramm = (...punkte) => ({ name: "h", histogram: { dataPoints: punkte } });
const gauge = (anzahl) => ({ name: "g", gauge: { dataPoints: Array.from({ length: anzahl }, () => ({ asDouble: 1 })) } });
const summe = (anzahl) => ({ name: "s", sum: { dataPoints: Array.from({ length: anzahl }, () => ({ asInt: 1 })) } });
const punktMitAchtGrenzen = { explicitBounds: [1, 2, 3, 4, 5, 6, 7, 8] };

for (const { name, metriken, serien } of [
  { name: "Histogramm mit acht Grenzen", metriken: [histogramm(punktMitAchtGrenzen)], serien: 11 },
  { name: "drei Gauge-Punkte", metriken: [gauge(3)], serien: 3 },
  { name: "zwei Summen-Punkte", metriken: [summe(2)], serien: 2 },
  { name: "alle Arten zusammen", metriken: [histogramm(punktMitAchtGrenzen), gauge(3), summe(2)], serien: 16 },
  {
    name: "Gauge-Punkte neben zehn Histogrammpunkten, zusammen ueber der Grenze von 150",
    metriken: [histogramm(...Array.from({ length: 10 }, () => punktMitAchtGrenzen)), gauge(41)],
    serien: 151,
  },
]) {
  test(`Serienrechnung: ${name} ergibt ${serien} Serien`, () => {
    assert.equal(serienGesamt(exportMit(...metriken)), serien);
  });
}

test("Auswahl des Exports: count-Summe 44 abgelehnt, 45 angenommen", () => {
  const tabelle = [
    { anzahl: 44, gaugePunkte: 1, erwartet: false },
    { anzahl: 45, gaugePunkte: 1, erwartet: true },
    { anzahl: 46, gaugePunkte: 1, erwartet: true },
    { anzahl: 45, gaugePunkte: 0, erwartet: false },
  ];
  for (const { anzahl, gaugePunkte: punkte, erwartet } of tabelle) {
    const export_ = exportMit(histogramm({ count: String(anzahl), explicitBounds: [1] }), gauge(punkte));
    assert.equal(exportEnthaeltVerkehr(export_, 45), erwartet, `count ${anzahl}, Gauge ${punkte}`);
  }
});

test("Messwerte: alle Serien des Exports bleiben unter 150 je Instanz, auch nach Anfragen an viele fremde Pfade", { timeout: ZEITGRENZE_MS }, async (t) => {
  const empfaenger = await startEmpfaenger();
  const srv = await starteHermesAufPglite({
    env: {
      METRIKEN_OTLP_URL: empfaenger.url,
      METRIKEN_OTLP_BENUTZER: "123456",
      METRIKEN_OTLP_TOKEN: TOKEN,
      METRIKEN_INTERVALL_MS: "50",
      RENDER_INSTANCE_ID: "instanz-test",
    },
  });
  try {
    const pfade = ["/healthz", "/api/plans", "/.well-known/security.txt", "/api/calls/call_1", "/api/calls/call_2/cancel"];
    for (const pfad of pfade) await abrufMitFrist(`${srv.localUrl}${pfad}`);
    for (let nr = 0; nr < FREMDE_PFADE; nr += 1) {
      await abrufMitFrist(`${srv.localUrl}/voice/+49151${nr}/x${nr}`, { method: nr % 2 ? "GET" : "POST" });
    }
    const gesendet = pfade.length + FREMDE_PFADE;
    const export_ = await srv.warteBis(t, () => empfaenger.exporte.findLast((e) => exportEnthaeltVerkehr(e, gesendet)), [empfaenger.ereignisse]);
    assert.ok(anfragenGezaehlt(export_) >= gesendet, "der Export enthaelt alle gesendeten Anfragen");
    assert.ok(gaugePunkte(export_).length > 0, "mindestens ein Gauge-Punkt wird gezaehlt");
    const serien = serienGesamt(export_);
    assert.ok(serien < SERIEN_BUDGET_JE_INSTANZ, `${serien} Serien, Budget ${SERIEN_BUDGET_JE_INSTANZ}`);
  } finally {
    await srv.stop();
    await empfaenger.stop();
  }
});
