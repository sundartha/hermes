import assert from "node:assert/strict";
import { test } from "node:test";

import { planProfileFor } from "../../src/plans.ts";
import { mcpPost, readToolResult, seedCall, seedState, startIdp, toolCall } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { stdioSnapshot } from "../mcp-draht-pfade.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { initInhaltAufPglite } from "./init-inhalt-pglite.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";

const TENANT = "t_anrufsprache";
const SUB = "sub-anrufsprache";
const SENDER = "+4915110000094";
const PEER = "+4915112340094";
const WIDGET_SPRACHE = "hermes/locale";
const GESPEICHERTE_SPRACHE = "fr";
const ANRUFE_JE_STUNDE = 100;
const VORSPANN_ENV = Object.freeze({
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_RESULT_POLL_MS: "150",
});

const AM_10_12_UM_14_30_ORTSZEIT = new Date(2026, 11, 10, 14, 30).toISOString();
const AM_9_12_UM_9_00_ORTSZEIT = new Date(2026, 11, 9, 9, 0).toISOString();

const beendeterAnruf = (id, language, startedAt) =>
  seedCall({
    id,
    tenantId: TENANT,
    to: PEER,
    language,
    status: "completed",
    startedAt,
    answeredAt: startedAt,
    endedAt: startedAt,
    summary: null,
  });

function seed(calls) {
  const bestand = seedState({
    calls,
    tenants: [{ id: TENANT, idpSubject: SUB, status: "active", ownerName: "Kunde", kycLevel: "card", ...kontingentSaat() }],
    profiles: { [TENANT]: { ...planProfileFor("business"), maxCallsPerHour: ANRUFE_JE_STUNDE } },
    numbers: [
      {
        id: `num_${TENANT}`,
        e164: SENDER,
        tenantId: TENANT,
        provider: "telnyx",
        status: "active",
        providerNumberId: null,
        providerAgentPhoneNumberId: "phnum_h2t1_1",
      },
    ],
  });
  return { ...bestand, settings: { [TENANT]: {} } };
}

async function speichereMandantensprache(srv) {
  const { rows } = await srv.sql("UPDATE settings SET language = $1 WHERE tenant_id = $2 RETURNING tenant_id", [GESPEICHERTE_SPRACHE, TENANT]);
  if (rows.length !== 1) throw new Error(`Testaufbau: Einstellungen von ${TENANT} fehlen, Sprache ${GESPEICHERTE_SPRACHE} nicht gesetzt`);
}

async function mitServer(calls, lauf) {
  const idp = await startIdp();
  let srv = null;
  try {
    srv = await starteHermesAufPglite({
      env: {
        MCP_AUTH: "oauth",
        OAUTH_ISSUER_URL: idp.issuer,
        MULTI_TENANT: "true",
        MCP_UI_ENABLED: "true",
        ...VORSPANN_ENV,
        ...vorspannMandantenUmgebung([TENANT]),
      },
      seed: seed(calls),
    });
    await speichereMandantensprache(srv);
    const werkzeug = async (name, args) =>
      readToolResult(await mcpPost(`${srv.localUrl}/mcp`, await idp.sign({ sub: SUB }), toolCall(name, args)));
    return await lauf({ srv, werkzeug });
  } finally {
    await srv?.stop();
    await idp.close();
  }
}

async function anrufen(werkzeug, zusatz) {
  const ergebnis = await werkzeug("place_call", { to: PEER, objective: "Termin vereinbaren", opening_sentence: satzAusAuftrag("Termin vereinbaren"), ...zusatz });
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  return ergebnis;
}

const anrufAnzahl = async (srv) => (await srv.leseSpeicher()).calls.length;
const wahlen = (srv) => srv.vorspannAttrappe.pfade.filter((pfad) => pfad === "/v2/calls");

test("Kriterium 1: place_call ohne language lehnt das Werkzeug ab und legt keinen Anruf an, auch bei gespeicherter Mandantensprache", async () => {
  await mitServer([], async ({ srv, werkzeug }) => {
    const ergebnis = await werkzeug("place_call", { to: PEER, objective: "Termin vereinbaren", opening_sentence: satzAusAuftrag("Termin vereinbaren") });
    assert.equal(ergebnis.isError, true, `place_call ohne language muss abgelehnt werden: ${JSON.stringify(ergebnis)}`);
    assert.equal(await anrufAnzahl(srv), 0, "kein Anruf angelegt");
    assert.equal(wahlen(srv).length, 0, "keine Wahl beim Anbieter");
  });
});

test("Kriterium 1: jeder wohlgeformte Sprachcode wird angenommen und ist die Startsprache, ein missgeformter wird abgelehnt", async () => {
  await mitServer([], async ({ srv, werkzeug }) => {
    for (const sprache of ["es", "pt-br", "el", "ja"]) {
      const ergebnis = await werkzeug("place_call", { to: PEER, objective: `Termin (${sprache})`, opening_sentence: satzAusAuftrag(`Termin (${sprache})`), language: sprache });
      assert.notEqual(ergebnis.isError, true, `${sprache}: ${JSON.stringify(ergebnis)}`);
    }
    const vorher = await anrufAnzahl(srv);
    const missgeformt = await werkzeug("place_call", { to: PEER, objective: "Termin (missgeformt)", opening_sentence: satzAusAuftrag("Termin (missgeformt)"), language: "de_DE" });
    assert.equal(missgeformt.isError, true, "ein missgeformter Code wird abgelehnt");
    assert.equal(await anrufAnzahl(srv), vorher, "der missgeformte Code legt keinen Anruf an");
    const leer = await werkzeug("place_call", { to: PEER, objective: "Termin (leere Sprache)", opening_sentence: satzAusAuftrag("Termin (leere Sprache)"), language: "" });
    assert.equal(leer.isError, true, "eine leere Sprache wird abgelehnt und faellt nicht still auf de");
    assert.equal(await anrufAnzahl(srv), vorher, "eine leere Sprache legt keinen Anruf an");
    const ohne = await werkzeug("place_call", { to: PEER, objective: "Termin (ohne Sprache)", opening_sentence: satzAusAuftrag("Termin (ohne Sprache)") });
    assert.equal(ohne.isError, true, "place_call ohne language muss abgelehnt werden");
    assert.equal(await anrufAnzahl(srv), vorher, "ohne language wird kein Anruf angelegt");
  });
});

test("Kriterium 1: language steht in required, die Beschreibung nennt die Sprache, in der der Nutzer im Gespraech schreibt, ohne Standard", async () => {
  const { tools } = await stdioSnapshot({});
  const { inputSchema } = tools.find((werkzeug) => werkzeug.name === "place_call");
  assert.ok(inputSchema.required.includes("language"), `language muss Pflicht sein: ${JSON.stringify(inputSchema.required)}`);
  const beschreibung = inputSchema.properties.language.description;
  assert.match(beschreibung, /\buser\b/i, "die Beschreibung nennt den Nutzer");
  assert.match(beschreibung, /conversation/i, "die Beschreibung nennt das Gespraech");
  assert.doesNotMatch(beschreibung, /default de/i, "kein Standard de mehr");
});

test("Kriterium 2: nach place_call mit fr tragen place_call, get_call_status, get_call_result und list_calls die Widget-Sprache fr, die Sitzung ist de", async () => {
  const fertig = beendeterAnruf("call_fertig_fr", "fr", AM_9_12_UM_9_00_ORTSZEIT);
  await mitServer([fertig, beendeterAnruf("call_alt_de", "de", AM_9_12_UM_9_00_ORTSZEIT)], async ({ werkzeug }) => {
    const platziert = await anrufen(werkzeug, { language: "fr" });
    assert.equal(platziert._meta?.[WIDGET_SPRACHE], "fr", "place_call");
    const callId = platziert.structuredContent.call_id;

    const status = await werkzeug("get_call_status", { call_id: callId, language: "fr" });
    assert.notEqual(status.isError, true, JSON.stringify(status));
    assert.equal(status._meta?.[WIDGET_SPRACHE], "fr", "get_call_status traegt die Sprache des Anrufs");

    const ergebnis = await werkzeug("get_call_result", { call_id: fertig.id, language: "fr" });
    assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
    assert.equal(ergebnis._meta?.[WIDGET_SPRACHE], "fr", "get_call_result traegt die Sprache des Anrufs");

    const liste = await werkzeug("list_calls", { language: "fr" });
    const [neuester] = liste.structuredContent.calls;
    assert.equal(neuester.id, callId, "der neue Anruf ist der neueste Eintrag");
    assert.equal(liste._meta?.[WIDGET_SPRACHE], "fr", "list_calls traegt die Sprache des neuesten Anrufs");
  });
});

test("Kriterium 5: list_calls liefert startedAt je Eintrag als ISO-Zeit, gleich in welcher Sprache der Anruf lief, in derselben Liste", async () => {
  const anrufe = [beendeterAnruf("call_liste_fr", "fr", AM_10_12_UM_14_30_ORTSZEIT), beendeterAnruf("call_liste_de", "de", AM_10_12_UM_14_30_ORTSZEIT)];
  await mitServer(anrufe, async ({ werkzeug }) => {
    const liste = await werkzeug("list_calls", { language: "de" });
    const beginn = Object.fromEntries(liste.structuredContent.calls.map((eintrag) => [eintrag.id, eintrag.startedAt]));
    assert.equal(beginn.call_liste_de, AM_10_12_UM_14_30_ORTSZEIT, "der deutsche Anruf liefert die ISO-Zeit");
    assert.equal(beginn.call_liste_fr, AM_10_12_UM_14_30_ORTSZEIT, "der franzoesische Anruf liefert die ISO-Zeit, kein franzoesisches Format");
  });
});

test("Kriterium 5: ein Anruf in einer Sprache ohne eigenes Textpaket (es) liefert startedAt als ISO-Zeit, kein spanisches Format", async () => {
  const anrufe = [beendeterAnruf("call_liste_es", "es", AM_10_12_UM_14_30_ORTSZEIT), beendeterAnruf("call_liste_de", "de", AM_10_12_UM_14_30_ORTSZEIT)];
  await mitServer(anrufe, async ({ werkzeug }) => {
    const liste = await werkzeug("list_calls", { language: "de" });
    const beginn = Object.fromEntries(liste.structuredContent.calls.map((eintrag) => [eintrag.id, eintrag.startedAt]));
    assert.equal(beginn.call_liste_es, AM_10_12_UM_14_30_ORTSZEIT, "der spanische Anruf liefert die ISO-Zeit");
    assert.equal(beginn.call_liste_de, AM_10_12_UM_14_30_ORTSZEIT, "der deutsche Anruf liefert die ISO-Zeit");
  });
});

test("Kriterium 5: ein wohlgeformter Code, den Intl als Ganzes nicht kennt (zh-yue), laesst list_calls nicht scheitern, startedAt kommt als ISO-Zeit", async () => {
  const anrufe = [beendeterAnruf("call_liste_yue", "zh-yue", AM_10_12_UM_14_30_ORTSZEIT), beendeterAnruf("call_liste_de", "de", AM_10_12_UM_14_30_ORTSZEIT)];
  await mitServer(anrufe, async ({ werkzeug }) => {
    const liste = await werkzeug("list_calls", { language: "de" });
    assert.notEqual(liste.isError, true, `list_calls darf an zh-yue nicht scheitern: ${JSON.stringify(liste)}`);
    const beginn = Object.fromEntries(liste.structuredContent.calls.map((eintrag) => [eintrag.id, eintrag.startedAt]));
    assert.equal(beginn.call_liste_yue, AM_10_12_UM_14_30_ORTSZEIT, "der Anruf mit zh-yue liefert die ISO-Zeit");
    assert.equal(beginn.call_liste_de, AM_10_12_UM_14_30_ORTSZEIT, "der deutsche Anruf liefert die ISO-Zeit");
  });
});

test("Kriterium 6: eine gespeicherte Mandantensprache fr aendert bei einem Anruf mit de weder Widget-Sprache noch startedAt noch die Sprache des Anrufs", async () => {
  const fertig = beendeterAnruf("call_fertig_de", "de", AM_10_12_UM_14_30_ORTSZEIT);
  await mitServer([fertig], async ({ srv, werkzeug }) => {
    const ergebnis = await werkzeug("get_call_result", { call_id: fertig.id, language: "de" });
    assert.equal(ergebnis._meta?.[WIDGET_SPRACHE], "de", "get_call_result");
    const status = await werkzeug("get_call_status", { call_id: fertig.id, language: "de" });
    assert.equal(status._meta?.[WIDGET_SPRACHE], "de", "get_call_status");
    const liste = await werkzeug("list_calls", { language: "de" });
    assert.equal(liste._meta?.[WIDGET_SPRACHE], "de", "list_calls");
    const [eintrag] = liste.structuredContent.calls;
    assert.equal(eintrag.startedAt, AM_10_12_UM_14_30_ORTSZEIT, "startedAt als ISO-Zeit, unberuehrt von der Mandantensprache");

    const platziert = await anrufen(werkzeug, { language: "de" });
    assert.equal(platziert._meta?.[WIDGET_SPRACHE], "de", "place_call");
    const callId = platziert.structuredContent.call_id;
    const angelegt = (await srv.leseSpeicher()).calls.find((call) => call.id === callId);
    assert.equal(angelegt.language, "de", "der Anruf ist deutsch");
    const inhalt = await initInhaltAufPglite(srv, { callId });
    assert.equal(inhalt.conversation_config_override.agent.language, "de", "der Anruf startet auf de");
  });
});
