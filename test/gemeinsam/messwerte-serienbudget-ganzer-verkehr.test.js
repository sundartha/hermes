import { test } from "node:test";
import assert from "node:assert/strict";

import { hebeAb, neueAnrufNummer, starteAnruf } from "../anrufe/el-bein-attrappe.js";
import { FERTIG } from "../anrufe/gespraech-nach-auflegen.js";
import { aufgelegt, erwarteErgebnisAusGanzemGespraech, starteWelt } from "../anrufe/welt-nach-auflegen.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { startEmpfaenger } from "./otlp-empfaenger.js";
import { exportNachJetzt, merkmaleVon, messwerteUmgebung, wartezeitMetrik } from "./wartezeit-export.js";

const SERIEN_BUDGET_JE_INSTANZ = 320;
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

test("Messwerte: alle Serien des Exports bleiben unter 320 je Instanz, auch nach Anfragen an viele fremde Pfade, einem ausgehenden Anruf ab dem Auftrag und einem Anruf mit Zusammenfassung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const empfaenger = await startEmpfaenger();
  const welt = await starteWelt({ env: { ...messwerteUmgebung(empfaenger), RENDER_INSTANCE_ID: "instanz-test" } });
  try {
    const pfade = ["/healthz", "/api/plans", "/.well-known/security.txt", "/api/calls/call_1", "/api/calls/call_2/cancel"];
    for (const pfad of pfade) await abrufMitFrist(`${welt.srv.localUrl}${pfad}`);
    for (let nr = 0; nr < FREMDE_PFADE; nr += 1) {
      await abrufMitFrist(`${welt.srv.localUrl}/voice/+49151${nr}/x${nr}`, { method: nr % 2 ? "GET" : "POST" });
    }
    const gesendet = pfade.length + FREMDE_PFADE;
    const auftrag = await starteAnruf(welt.srv, neueAnrufNummer(0));
    assert.equal(auftrag.status, 200, JSON.stringify(auftrag.koerper));
    assert.equal((await hebeAb(welt.srv, welt.signer, auftrag.koerper.callId)).status, 200);
    await welt.srv.hintergrund.abwarten();
    const callId = "call_serienbudget";
    welt.anbieter.gespraechIst(callId, FERTIG);
    await aufgelegt(welt, callId);
    await erwarteErgebnisAusGanzemGespraech(t, welt, { callId });
    const export_ = await exportNachJetzt(t, empfaenger);
    assert.ok(anfragenGezaehlt(export_) >= gesendet, "der Export enthaelt alle gesendeten Anfragen");
    assert.ok(gaugePunkte(export_).length > 0, "mindestens ein Gauge-Punkt wird gezaehlt");
    const strecken = wartezeitMetrik(export_)?.histogram.dataPoints.map((punkt) => merkmaleVon(punkt).strecke) ?? [];
    assert.deepEqual(["abheben_bis_erstes_wort", "auflegen_bis_ergebnis", "auftrag_bis_gewaehlt"].filter((strecke) => !strecken.includes(strecke)), [], "Strecken der Wartezeit, die im Budget nicht mitzaehlen");
    const serien = serienGesamt(export_);
    assert.ok(serien < SERIEN_BUDGET_JE_INSTANZ, `${serien} Serien, Budget ${SERIEN_BUDGET_JE_INSTANZ}`);
  } finally {
    await welt.stop();
    await empfaenger.stop();
  }
});
