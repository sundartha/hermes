import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite, warteBis } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { OTLP_MESSWERTE_TOKEN as TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";

const ZEITGRENZE_MS = 120_000;

const speicherStandBis = (t, srv, genug) =>
  srv.warteBis(t, async () => {
    const stand = await srv.leseSpeicher();
    return genug(stand) && stand;
  });

const MS_JE_S = 1000;
const ANGELEGT_VOR_S = 50;
const KLINGELZEIT_S = 9;
const HTTP_OK = 200;
const ENDE = "hermes.call.ended";
const DAUER = "hermes.call.duration";
const ANNAHME = "hermes.call.answer_time";
const EL_ENV = {
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_API_KEY: "el-ende-schluessel",
  METRIKEN_OTLP_TOKEN: TOKEN,
  METRIKEN_INTERVALL_MS: "50",
};
const FEHLER_403 = {
  code: 403,
  reason: "unexpected status from INVITE response: sip status: 403: Unverified origination number D51 (SIP 403)",
};

const metrikenVon = (export_) => export_.resourceMetrics.flatMap((r) => r.scopeMetrics).flatMap((s) => s.metrics);
const labelsVon = (punkt) => Object.fromEntries(punkt.attributes.map((a) => [a.key, a.value.stringValue]));

const summenVon = (export_, name) =>
  metrikenVon(export_)
    .filter((m) => m.name === name && m.sum)
    .flatMap((m) => m.sum.dataPoints)
    .map((p) => ({ labels: labelsVon(p), wert: Number(p.asInt ?? p.asDouble) }));

const histogrammeVon = (export_, name) =>
  metrikenVon(export_)
    .filter((m) => m.name === name && m.histogram)
    .flatMap((m) => m.histogram.dataPoints)
    .map((p) => ({
      labels: labelsVon(p),
      summe: p.sum,
      anzahl: Number(p.count),
      grenzen: p.explicitBounds,
      eimer: p.bucketCounts.map(Number),
    }));

const bisGrenze = (punkt, sekunden) => {
  const ende = punkt.grenzen.findIndex((grenze) => grenze >= sekunden);
  return punkt.eimer.slice(0, ende + 1).reduce((a, b) => a + b, 0);
};

const exportBis = (t, empfaenger, auswahl) =>
  warteBis(t, { quellen: [empfaenger.ereignisse] }, () => empfaenger.exporte.map(auswahl).findLast((punkte) => punkte.length > 0));

const endeExportBis = (t, empfaenger) => exportBis(t, empfaenger, (e) => summenVon(e, ENDE));

async function starteAnbieter(gespraeche) {
  const server = http.createServer((req, res) => {
    const pfad = new URL(req.url, "http://anbieter.test").pathname;
    const id = decodeURIComponent(pfad.slice(pfad.lastIndexOf("/") + 1));
    const gespraech = gespraeche[id];
    res.writeHead(gespraech ? HTTP_OK : 404, { "content-type": "application/json" });
    res.end(JSON.stringify(gespraech ?? {}));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function mitAnbieter({ gespraeche, anrufe }, lauf) {
  const anbieter = await starteAnbieter(gespraeche);
  const empfaenger = await startEmpfaenger();
  const srv = await starteHermesAufPglite({
    env: { ...EL_ENV, ELEVENLABS_API_BASE: anbieter.url, METRIKEN_OTLP_URL: empfaenger.url, FRISTEN_TAKT_MS: "40" },
    seed: seedState({ calls: anrufe }),
  });
  try {
    return await lauf({ srv, empfaenger });
  } finally {
    await srv.stop();
    await empfaenger.stop();
    await anbieter.close();
  }
}

const vorSekunden = (s) => new Date(Date.now() - s * MS_JE_S).toISOString();

const elAnruf = (id, laufzeitS, zusatz = {}) =>
  seedCall({
    id,
    provider: "telnyx",
    startedAt: vorSekunden(laufzeitS),
    answeredAt: vorSekunden(laufzeitS),
    fristAbfrageAt: vorSekunden(laufzeitS),
    maxDurationS: 3600,
    elevenlabsConversationId: `conv_${id}`,
    ...zusatz,
  });

const gespraech = (id, status, metadata) => ({ conversation_id: `conv_${id}`, status, transcript: [], analysis: null, metadata });

const beendet = (t, srv, id) => speicherStandBis(t, srv, (s) => s.calls.find((c) => c.id === id)?.status !== "active");

test("EL-Ende S7: ein vom Anbieter als beendet gemeldeter Anruf mit 0 s Dauer zaehlt als failed no-answer, nie als completed", { timeout: ZEITGRENZE_MS }, async (t) => {
  const gespraeche = { conv_nie: gespraech("nie", "done", { call_duration_secs: 0, error: null }) };
  await mitAnbieter({ gespraeche, anrufe: [elAnruf("nie", 5)] }, async ({ srv, empfaenger }) => {
    await beendet(t, srv, "nie");
    const punkte = await endeExportBis(t, empfaenger);
    assert.deepEqual(punkte, [{ labels: { direction: "outbound", ergebnis: "failed", grund: "no-answer" }, wert: 1 }]);
    assert.ok(!punkte.some((p) => p.labels.ergebnis === "completed"));
  });
});

test("EL-Ende S25: done mit sip status 403 ohne Dauer zaehlt als failed not-placed", { timeout: ZEITGRENZE_MS }, async (t) => {
  const gespraeche = { conv_abgelehnt: gespraech("abgelehnt", "done", { error: FEHLER_403 }) };
  await mitAnbieter({ gespraeche, anrufe: [elAnruf("abgelehnt", 5)] }, async ({ srv, empfaenger }) => {
    await beendet(t, srv, "abgelehnt");
    const punkte = await endeExportBis(t, empfaenger);
    assert.deepEqual(punkte, [{ labels: { direction: "outbound", ergebnis: "failed", grund: "not-placed" }, wert: 1 }]);
  });
});

const dauerAbAbhebenS = (stand, id) => {
  const anruf = stand.calls.find((c) => c.id === id);
  return (Date.parse(anruf.endedAt) - Date.parse(anruf.answeredAt)) / MS_JE_S;
};

test("EL-Ende S12/S13: Dauer ab dem Abheben nach Hermes' Uhr landet in den Eimern, die Anbieterdauer 42 s und 600 s zaehlt nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const gespraeche = {
    conv_kurz: gespraech("kurz", "done", { call_duration_secs: 42, error: null }),
    conv_lang: gespraech("lang", "done", { call_duration_secs: 600, error: null }),
  };
  const anrufe = [elAnruf("kurz", 30), elAnruf("lang", 590)];
  await mitAnbieter({ gespraeche, anrufe }, async ({ srv, empfaenger }) => {
    await beendet(t, srv, "kurz");
    await beendet(t, srv, "lang");
    const stand = await srv.leseSpeicher();
    const erwartet = dauerAbAbhebenS(stand, "kurz") + dauerAbAbhebenS(stand, "lang");
    const dauer = await exportBis(t, empfaenger, (e) => {
      const punkte = histogrammeVon(e, DAUER);
      return punkte.length === 1 && punkte[0].anzahl === 2 ? punkte : [];
    });
    assert.deepEqual(dauer[0].labels, { direction: "outbound" });
    assert.ok(Math.abs(dauer[0].summe - erwartet) < 0.001, `Summe ${dauer[0].summe} statt ${erwartet} (Ende minus Abheben)`);
    assert.equal(bisGrenze(dauer[0], 60), 1);
    assert.equal(bisGrenze(dauer[0], 600), 2);
  });
});

test("EL-Ende S14: Anruf vor 50 s angelegt, Anbieterdauer 42 s: genau eine Annahmezeit zwischen 8 und 10 s", { timeout: ZEITGRENZE_MS }, async (t) => {
  const gespraeche = { conv_ein: gespraech("ein", "done", { call_duration_secs: 42, error: null }) };
  await mitAnbieter({ gespraeche, anrufe: [elAnruf("ein", ANGELEGT_VOR_S, { answeredAt: vorSekunden(ANGELEGT_VOR_S - KLINGELZEIT_S) })] }, async ({ srv, empfaenger }) => {
    await beendet(t, srv, "ein");
    const gespeichert = (await srv.leseSpeicher()).calls.find((c) => c.id === "ein");
    const erwartet = (Date.parse(gespeichert.answeredAt) - Date.parse(gespeichert.startedAt)) / MS_JE_S;
    const [annahme] = await exportBis(t, empfaenger, (e) => histogrammeVon(e, ANNAHME));
    assert.equal(annahme.anzahl, 1);
    assert.ok(Math.abs(annahme.summe - erwartet) < 0.001, `Summe ${annahme.summe} statt ${erwartet}`);
    const text = JSON.stringify(empfaenger.exporte);
    for (const verboten of ["+4915112345678", "conv_ein", "call_test1"]) assert.ok(!text.includes(verboten));
  });
});

test("EL-Ende S15: 0 s Dauer liefert weder Dauer noch Annahmezeit", { timeout: ZEITGRENZE_MS }, async (t) => {
  const gespraeche = { conv_null: gespraech("null", "done", { call_duration_secs: 0, error: null }) };
  await mitAnbieter({ gespraeche, anrufe: [elAnruf("null", 5, { answeredAt: null })] }, async ({ srv, empfaenger }) => {
    await beendet(t, srv, "null");
    await endeExportBis(t, empfaenger);
    const nachEnde = empfaenger.exporte.length;
    await exportBis(t, empfaenger, () => (empfaenger.exporte.length >= nachEnde + 2 ? [true] : []));
    assert.ok(empfaenger.exporte.every((e) => histogrammeVon(e, DAUER).length === 0 && histogrammeVon(e, ANNAHME).length === 0));
  });
});

test("EL-Ende S16: laufendes Gespraech ohne Dauer, dann cancel_call: keine Dauer, keine Annahmezeit", { timeout: ZEITGRENZE_MS }, async (t) => {
  const gespraeche = { conv_lauf: gespraech("lauf", "in-progress", { error: null }) };
  await mitAnbieter({ gespraeche, anrufe: [elAnruf("lauf", 5, { answeredAt: null })] }, async ({ srv, empfaenger }) => {
    const abbruch = await abrufMitFrist(`${srv.localUrl}/api/calls/lauf/cancel`, {
      method: "POST",
      headers: { "X-Internal-Tenant": BOOTSTRAP_TENANT_ID },
    });
    assert.equal(abbruch.status, HTTP_OK);
    await endeExportBis(t, empfaenger);
    const nachEnde = empfaenger.exporte.length;
    await exportBis(t, empfaenger, () => (empfaenger.exporte.length >= nachEnde + 2 ? [true] : []));
    assert.ok(empfaenger.exporte.every((e) => histogrammeVon(e, DAUER).length === 0 && histogrammeVon(e, ANNAHME).length === 0));
  });
});
