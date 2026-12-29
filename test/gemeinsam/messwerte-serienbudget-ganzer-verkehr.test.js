import { test } from "node:test";
import assert from "node:assert/strict";

import { startIdp, toolCall } from "../helpers.js";
import { OAUTH_SUBJECT } from "../mcp-draht-pfade.js";
import { hebeAb, neueAnrufNummer, starteAnruf } from "../anrufe/el-bein-attrappe.js";
import { FERTIG, folgenVon } from "../anrufe/gespraech-nach-auflegen.js";
import { aufgelegt, starteWelt, warte } from "../anrufe/welt-nach-auflegen.js";
import { zaehlerPunkte } from "./anbieter-messung-export.mjs";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { startEmpfaenger } from "./otlp-empfaenger.js";
import { exportNachJetzt, merkmaleVon, messwerteUmgebung, wartezeitMetrik } from "./wartezeit-export.js";
import { CHATGPT_ADRESSE, CLAUDE_ADRESSE, mcpAnfrage, werkzeugaufrufeIn } from "./werkzeugaufrufe-export.js";

const SERIEN_BUDGET_JE_INSTANZ = 450;
const SERIEN_JE_HISTOGRAMM_OHNE_GRENZEN = 3;
const ZEITGRENZE_MS = 120_000;
const FREMDE_PFADE = 40;
const ERFUNDENE_WERKZEUGE = 40;
const WERKZEUGE = [
  "answer_consult", "await_call_event", "cancel_call", "check_inbox", "get_agent_number", "get_agent_status",
  "get_call_result", "get_call_status", "list_action_items", "list_calls", "place_call",
];
const MODELLZWECKE = ["briefing", "oberflaechentexte", "uebersetzung", "zusammenfassung"];
const MIT_BRIEFING = { PRECALL_BRIEFING_ENABLED: "true", ASSISTANT_CONTEXT_ENABLED: "true" };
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

const ergebnisGemeldet = async ({ srv }, callId) => {
  const { meldungen } = await folgenVon(srv.sql, callId);
  return meldungen.length > 0;
};

const mitAnmeldung = ({ issuer }) => ({ MCP_AUTH: "oauth", OAUTH_ISSUER_URL: issuer, OWNER_IDP_SUBJECT: OAUTH_SUBJECT });

async function rufeWerkzeugAuf(srv, { name, argumente, adresse, token }) {
  const antwort = await mcpAnfrage(`${srv.localUrl}/mcp`, { nachricht: toolCall(name, argumente), adresse, token });
  assert.equal(antwort.status, 200, name);
  await antwort.text();
}

async function lasseUebersetzen(srv, { callId, token }) {
  await rufeWerkzeugAuf(srv, { name: "get_call_result", argumente: { call_id: callId, language: "en" }, adresse: CLAUDE_ADRESSE, token });
  await rufeWerkzeugAuf(srv, { name: "get_agent_status", argumente: { language: "pt" }, adresse: CLAUDE_ADRESSE, token });
}

async function rufeJedesWerkzeugAuf(srv, token) {
  const namen = [...WERKZEUGE, ...Array.from({ length: ERFUNDENE_WERKZEUGE }, (_, nr) => `erfundenes_werkzeug_${nr}`)];
  for (const adresse of [CLAUDE_ADRESSE, CHATGPT_ADRESSE]) {
    for (const argumente of [{}, { language: "de" }]) {
      for (const name of namen) await rufeWerkzeugAuf(srv, { name, argumente, adresse, token });
    }
  }
}

const gezaehlteWerkzeuge = (export_) => {
  const namen = Object.keys(werkzeugaufrufeIn(export_)).map((reihe) => reihe.split(" ")[0]);
  return [...new Set(namen)].sort();
};

const gezaehlteModellzwecke = (export_) => zaehlerPunkte([export_]).filter(({ anbieter }) => anbieter === "anthropic").map(({ vorgang }) => vorgang);

test("Messwerte: alle Serien des Exports bleiben unter 450 je Instanz, auch nach Anfragen an viele fremde Pfade, einem ausgehenden Anruf ab dem Auftrag, einem Anruf mit Zusammenfassung, Aufrufen aller Werkzeuge und Modellaufrufen zu jedem Zweck", { timeout: ZEITGRENZE_MS }, async (t) => {
  const empfaenger = await startEmpfaenger();
  const idp = await startIdp();
  const welt = await starteWelt({ env: { ...messwerteUmgebung(empfaenger), RENDER_INSTANCE_ID: "instanz-test", ...mitAnmeldung(idp), ...MIT_BRIEFING } });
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
    await warte(t, welt, { worauf: "Meldung an den Kunden über das Ergebnis", bis: () => ergebnisGemeldet(welt, callId) });
    const token = await idp.sign({ sub: OAUTH_SUBJECT });
    await rufeJedesWerkzeugAuf(welt.srv, token);
    await lasseUebersetzen(welt.srv, { callId, token });
    const export_ = await exportNachJetzt(t, empfaenger);
    assert.ok(anfragenGezaehlt(export_) >= gesendet, "der Export enthaelt alle gesendeten Anfragen");
    assert.ok(gaugePunkte(export_).length > 0, "mindestens ein Gauge-Punkt wird gezaehlt");
    const strecken = wartezeitMetrik(export_)?.histogram.dataPoints.map((punkt) => merkmaleVon(punkt).strecke) ?? [];
    assert.deepEqual(["abheben_bis_erstes_wort", "auflegen_bis_ergebnis", "auftrag_bis_gewaehlt"].filter((strecke) => !strecken.includes(strecke)), [], "Strecken der Wartezeit, die im Budget nicht mitzaehlen");
    assert.deepEqual(gezaehlteWerkzeuge(export_), [...WERKZEUGE, "unbekannt"], "Werkzeuge, die im Budget mitzaehlen");
    assert.deepEqual([...new Set(gezaehlteModellzwecke(export_))], MODELLZWECKE, "Zwecke der Modellaufrufe, die im Budget mitzaehlen");
    const serien = serienGesamt(export_);
    assert.ok(serien < SERIEN_BUDGET_JE_INSTANZ, `${serien} Serien, Budget ${SERIEN_BUDGET_JE_INSTANZ}`);
  } finally {
    await welt.stop();
    await idp.close();
    await empfaenger.stop();
  }
});
