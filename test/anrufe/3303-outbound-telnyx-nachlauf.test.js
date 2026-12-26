import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";

import { KOSTENART, KOSTENPROFIL, pflichtTraegerFuerProfil } from "../../src/begriffe/kostenarten.ts";
import { nachlaufPolitikFuer } from "../../src/elevenlabs/nachlauf-politik.ts";
import { makeVoiceRoutes } from "../../src/anrufe/routen/voice.ts";
import { hangup } from "../../src/begriffe/directives.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { seedCall, seedState, startTelnyxProvisioningMock } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { CONV_ID, isoVor, starteAnbieterAttrappe } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { geschriebeneZeilen, protokolliereTranskript, transkriptGeschlossen } from "./transkript-protokoll.js";

const OUTBOUND_EL = KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI;
const ZEITGRENZE_MS = 120_000;
const POLL_TAKT_MS = 200;
const FRISTEN_TAKT_MS = 40;
const LANGER_TAKT_MS = 60000;
const MAX_DAUER_S = 3600;
const FRISCH_S = 5;
const JUNG_GEBUNDEN_S = 1;
const ALT_GEBUNDEN_S = 30;
const EINMAL = 1;
const ZWEIMAL = 2;
const HTTP_OK = 200;
const GRUND_GESCHEITERT = "el_uebergabe_gescheitert";
const KURZFASSUNG_VON_ELEVENLABS = "Termin am Donnerstag um 10 Uhr vereinbart.";
const NAECHSTER_SCHRITT = "Termin am Donnerstag um 10 Uhr eintragen";
const ZEILEN = ["Guten Tag, hier spricht ein KI-Assistent im Auftrag von Jonas Beispiel.", "Donnerstag um zehn passt."];
const EL_KOSTEN_USD = 0.12;
const GESPRAECH_S = 60;
const NACHLAUF_BEGONNEN_VOR_S = 20;

const GESPRAECH_FERTIG = Object.freeze({
  conversation_id: CONV_ID,
  status: "done",
  transcript: [{ role: "agent", message: ZEILEN[0] }, { role: "user", message: ZEILEN[1] }],
  analysis: { call_successful: "success", transcript_summary: KURZFASSUNG_VON_ELEVENLABS, data_collection_results: { appointment_date: { value: "Donnerstag" }, next_steps: { value: NAECHSTER_SCHRITT } } },
  metadata: { call_duration_secs: GESPRAECH_S, cost_fiat: EL_KOSTEN_USD, phone_call: { direction: "inbound", call_id: "sip_3303" } },
});

test("3303-K3: Nachlauf-Politik ausgehend = Inbound-EL (Carrier-Ende, kein Anker) plus Aufgaben, klingelnd wie gebunden", () => {
  const inboundEl = nachlaufPolitikFuer({ costProfile: KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI });
  const soll = { ...inboundEl, naechsteSchritteAlsAufgabe: true };
  for (const call of [{ costProfile: OUTBOUND_EL }, { costProfile: OUTBOUND_EL, answeredAt: isoVor(FRISCH_S), elevenlabsConversationId: CONV_ID }])
    assert.deepEqual({ ...nachlaufPolitikFuer(call) }, soll);
  assert.deepEqual(pflichtTraegerFuerProfil(OUTBOUND_EL).sort(), [KOSTENART.ELEVENLABS_CONVAI, KOSTENART.TELNYX_CALL_RECORDS].sort());
});

const ausgehend = (id, extra = {}) =>
  seedCall({ id, provider: "telnyx", twilioSid: `v3:${id}`, maxDurationS: MAX_DAUER_S, costProfile: OUTBOUND_EL, ...extra });
const abgehoben = (id, extra = {}) => {
  const answeredAt = isoVor(FRISCH_S);
  return ausgehend(id, { answeredAt, startedAt: answeredAt, ...extra });
};
const gebundenVorS = new Map();
const gebunden = (id, vorS = FRISCH_S) => {
  gebundenVorS.set(id, vorS);
  return abgehoben(id, { elevenlabsConversationId: CONV_ID });
};
const BINDUNG_SETZEN_SQL = "UPDATE call SET el_bound_at = now() - make_interval(secs => $1) WHERE id = $2";
async function bindungSetzen(srv, id, vorS) {
  await srv.sql(BINDUNG_SETZEN_SQL, [vorS, id]);
  await setzeFrist(srv.sql, { callId: id, art: "abfrage", inZeit: `-${vorS} seconds` });
}

async function mitServer({ calls, pollMs = POLL_TAKT_MS }, run) {
  const el = await starteAnbieterAttrappe();
  const telnyx = await startTelnyxProvisioningMock();
  const telnyxEnv = { TELNYX_API_BASE: telnyx.url, TELNYX_API_KEY: "KEYtest-3303", TELNYX_ACCOUNT_SID: "acct_3303" };
  const srv = await starteHermesAufPglite({
    env: { ELEVENLABS_API_BASE: el.url, ELEVENLABS_API_KEY: "test-key", ELEVENLABS_RESULT_POLL_MS: String(pollMs), FRISTEN_TAKT_MS: String(FRISTEN_TAKT_MS), ...telnyxEnv },
    seed: seedState({ settings: { allowSummaries: false }, calls }),
  });
  try {
    await protokolliereTranskript(srv.sql);
    for (const [id, vorS] of gebundenVorS) {
      if (calls.some((call) => call.id === id)) await bindungSetzen(srv, id, vorS);
    }
    await run({ srv, el, telnyx });
  } finally {
    await srv.stop();
    await telnyx.close();
    await el.close();
  }
}

const anrufIn = (stand, id) => stand.calls.find((eintrag) => eintrag.id === id);
const meldungenFuer = (stand, id) => stand.notifications.filter((meldung) => meldung.callId === id);
const traegerFuer = async (srv, id) =>
  (await srv.sql("SELECT traeger FROM call_cost_evidence WHERE call_id = $1 ORDER BY traeger", [id])).rows.map((zeile) => zeile.traeger);

const standWenn = (srv, passt) => async () => {
  const stand = await srv.leseSpeicher();
  return passt(stand) && stand;
};
const abgerechnet = (srv, id) => standWenn(srv, (stand) => Boolean(anrufIn(stand, id)?.billedAt));
const abgeschlossen = (srv, ids) => standWenn(srv, (stand) => ids.every((id) => anrufIn(stand, id)?.billedAt && meldungenFuer(stand, id).length > 0));
const geschlossenUndAbgerechnet = (srv, id) => async () => {
  const stand = await srv.leseSpeicher();
  return Boolean(anrufIn(stand, id)?.billedAt) && (await transkriptGeschlossen(srv.sql, id)) && (await traegerFuer(srv, id)).length > 0 && stand;
};
const KEINE_MELDUNG_OHNE_ZUSAMMENFASSUNG = "Zusammenfassungen aus: keine Meldung, auch nicht mit der Kurzfassung von ElevenLabs";

const post = (srv, pfad, felder = {}) =>
  abrufMitFrist(`${srv.localUrl}${pfad}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(felder).toString() });
const postStatus = (srv, id, status) => post(srv, `/voice/status?callId=${id}`, { CallStatus: status });
const postRueckfall = async (srv, id, quelle) => (await post(srv, `/voice/el-rueckfall?${new URLSearchParams({ callId: id, quelle })}`)).text();

async function pruefeGesichertesGespraech({ t, srv, meldungen = 0 }, stand, id) {
  const call = anrufIn(stand, id);
  assert.equal(call.summary, null, "die Kurzfassung von ElevenLabs steht nicht am Anruf");
  assert.equal(call.objectiveAchieved, null, "ohne Bewertung durch Hermes steht am Anruf kein Ziel");
  assert.deepEqual((await geschriebeneZeilen(srv.sql, id)).map((zeile) => zeile.text), ZEILEN, "die Gespraechszeilen sind gesichert");
  await srv.warteBis(t, () => transkriptGeschlossen(srv.sql, id));
  assert.deepEqual(anrufIn(await srv.leseSpeicher(), id).transcript, [], "nach dem Abschluss ist das Transkript geloescht");
  assert.deepEqual(stand.actionItems.filter((aufgabe) => aufgabe.callId === id).map((aufgabe) => aufgabe.text), [NAECHSTER_SCHRITT]);
  assert.equal(call.sipCallId ?? null, null, "kein telnyx_sip-Join-Schluessel");
  assert.deepEqual(await traegerFuer(srv, id), [KOSTENART.ELEVENLABS_CONVAI], "EL-Beleg, kein telnyx_sip");
  assert.equal(meldungenFuer(stand, id).length, meldungen, meldungen > 0 ? "Abschluss genau einmal" : KEINE_MELDUNG_OHNE_ZUSAMMENFASSUNG);
}

test("3303-K3: /voice/status completed eines gebundenen Auftrags -> Gespraech ohne Text von ElevenLabs gesichert, completed, Abschluss genau einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  const id = "call_3303_k3";
  await mitServer({ calls: [gebunden(id)] }, async ({ srv, el }) => {
    await srv.warteBis(t, () => el.gets().length >= EINMAL, [el.ereignisse]);
    await postStatus(srv, id, "completed");
    await srv.warteBis(t, () => srv.stdout.includes("[el-inbound] nachlauf gestartet"));
    el.setzeAntwort(GESPRAECH_FERTIG);
    const stand = await srv.warteBis(t, geschlossenUndAbgerechnet(srv, id));
    assert.equal(anrufIn(stand, id).status, "completed");
    await pruefeGesichertesGespraech({ t, srv }, stand, id);

    await postStatus(srv, id, "completed");
    await srv.warteBis(t, () => srv.stdout.split("[voice/status]").length > ZWEIMAL);
    assert.equal(anrufIn(await srv.leseSpeicher(), id).billedAt, anrufIn(stand, id).billedAt);
    assert.equal(await buchungenFuer(srv, id), EINMAL, "Abschluss genau einmal: eine Abrechnungsbuchung");
    assert.equal(meldungenFuer(await srv.leseSpeicher(), id).length, 0, KEINE_MELDUNG_OHNE_ZUSAMMENFASSUNG);
  });
});

test("3303-K10: cancel_call auf einen gebundenen Auftrag -> Telnyx-Leitung 1x beendet, Ergebnis gesichert, cancelled, Abschluss 1x", { timeout: ZEITGRENZE_MS }, async (t) => {
  const id = "call_3303_k10";
  await mitServer({ calls: [gebunden(id)], pollMs: LANGER_TAKT_MS }, async ({ srv, el, telnyx }) => {
    await srv.warteBis(t, () => el.gets().length >= EINMAL, [el.ereignisse]);
    el.setzeAntwort(GESPRAECH_FERTIG);
    const res = await abrufMitFrist(`${srv.localUrl}/api/calls/${id}/cancel`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.deepEqual(await res.json(), { status: "cancelled" });
    await srv.warteBis(t, abgeschlossen(srv, [id]));
    const stand = await srv.warteBis(t, geschlossenUndAbgerechnet(srv, id));
    assert.equal(anrufIn(stand, id).status, "cancelled");
    assert.equal(telnyx.requests.filter((anfrage) => anfrage.method === "POST" && anfrage.path.endsWith(`/Calls/v3:${id}`)).length, EINMAL);
    assert.equal(el.deletes().length, 0);
    await pruefeGesichertesGespraech({ t, srv, meldungen: EINMAL }, stand, id);
  });
});

const NACHLAUF_SETZEN_SQL = "UPDATE call SET el_nachlauf_started_at = now() - make_interval(secs => $1) WHERE id = $2";

test("6185: cancel_call auf einen gebundenen Auftrag mit begonnenem Nachlauf -> cancelled mit dem Traeger-Ende als Endzeitpunkt, Abschluss 1x", { timeout: ZEITGRENZE_MS }, async (t) => {
  const id = "call_6185_traeger_ende";
  await mitServer({ calls: [gebunden(id)], pollMs: LANGER_TAKT_MS }, async ({ srv, el }) => {
    await srv.warteBis(t, () => el.gets().length >= EINMAL, [el.ereignisse]);
    el.setzeAntwort(GESPRAECH_FERTIG);
    await srv.sql(NACHLAUF_SETZEN_SQL, [NACHLAUF_BEGONNEN_VOR_S, id]);
    const traegerEnde = anrufIn(await srv.leseSpeicher(), id).elNachlaufStartedAt;
    assert.ok(traegerEnde, "der Nachlauf hat begonnen");
    const res = await abrufMitFrist(`${srv.localUrl}/api/calls/${id}/cancel`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.deepEqual(await res.json(), { status: "cancelled" });
    const stand = await srv.warteBis(t, abgeschlossen(srv, [id]));
    const call = anrufIn(stand, id);
    assert.equal(call.status, "cancelled");
    assert.equal(call.endedAt, traegerEnde, "bei Traeger-Ende-Politik ist der Endzeitpunkt der Nachlaufbeginn, nicht der Abbruchzeitpunkt");
    assert.equal(meldungenFuer(stand, id).length, EINMAL, "Abschluss genau einmal");
  });
});

const ENDE_DURCH_ABBRUCH = "cancelled";
const ENDE_DURCH_ANBIETER = "completed";
const BUCHUNGEN_SQL = "SELECT count(*)::int AS anzahl FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'";
const buchungenFuer = async (srv, id) => {
  const [{ anzahl }] = (await srv.sql(BUCHUNGEN_SQL, [id])).rows;
  return anzahl;
};
const auflegenFuer = (telnyx, id) => telnyx.requests.filter((anfrage) => anfrage.method === "POST" && anfrage.path.endsWith(`/Calls/v3:${id}`));

test("6185: cancel_call und Auflegen-Ereignis an /voice/status gleichzeitig -> Status des ersten Endes, endedAt und billedAt gesetzt, genau eine Abrechnungsbuchung, aufgelegt nur vom gewinnenden Abbruch", { timeout: ZEITGRENZE_MS }, async (t) => {
  const id = "call_6185_abbruch_und_status";
  await mitServer({ calls: [gebunden(id)], pollMs: LANGER_TAKT_MS }, async ({ srv, el, telnyx }) => {
    await srv.warteBis(t, () => el.gets().length >= EINMAL, [el.ereignisse]);
    el.setzeAntwort(GESPRAECH_FERTIG);
    const [abbruch, meldung] = await Promise.all([
      abrufMitFrist(`${srv.localUrl}/api/calls/${id}/cancel`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }),
      postStatus(srv, id, ENDE_DURCH_ANBIETER),
    ]);
    assert.deepEqual(await abbruch.json(), { status: ENDE_DURCH_ABBRUCH });
    assert.equal(meldung.status, HTTP_OK);
    await meldung.text();
    const stand = await srv.warteBis(t, abgeschlossen(srv, [id]));
    const call = anrufIn(stand, id);
    assert.ok([ENDE_DURCH_ABBRUCH, ENDE_DURCH_ANBIETER].includes(call.status), `der Anruf endet mit dem Status eines der beiden Enden, nicht ${call.status}`);
    assert.ok(call.endedAt, "der Anruf hat einen Endzeitpunkt");
    assert.ok(call.billedAt, "der Anruf ist abgerechnet (billedAt gesetzt)");
    assert.equal(await buchungenFuer(srv, id), EINMAL, "genau eine Abrechnungsbuchung des Anrufs, nicht eine je Ende");
    assert.equal(meldungenFuer(stand, id).length, EINMAL, "Abschluss genau einmal");
    const erwartetesAuflegen = call.status === ENDE_DURCH_ABBRUCH ? EINMAL : 0;
    assert.equal(auflegenFuer(telnyx, id).length, erwartetesAuflegen, "aufgelegt wird nur vom gewinnenden Abbruch, und dann genau einmal");
    await postStatus(srv, id, ENDE_DURCH_ANBIETER);
    await srv.warteBis(t, () => srv.stdout.split("[voice/status]").length > ZWEIMAL);
    const danach = anrufIn(await srv.leseSpeicher(), id);
    assert.deepEqual([danach.status, danach.endedAt, danach.billedAt], [call.status, call.endedAt, call.billedAt], "ein spaeteres Ende ueberschreibt das erste nicht");
    assert.equal(await buchungenFuer(srv, id), EINMAL, "auch danach genau eine Abrechnungsbuchung");
  });
});

const MS_PER_MINUTE = 60_000;
const GRUND_ANBIETER_ABBRUCH = "provider-error";
const MINUTEN_SQL = "SELECT quantity::int AS minuten FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'";
const GESPRAECHSERGEBNISSE = [
  { fall: "fertig", antwort: GESPRAECH_FERTIG, status: "completed", grund: null, meldungen: 0 },
  { fall: "vom Anbieter nach dem Abheben abgebrochen", antwort: { ...GESPRAECH_FERTIG, status: "failed" }, status: "failed", grund: GRUND_ANBIETER_ABBRUCH, meldungen: EINMAL },
];

for (const { fall, antwort, status, grund, meldungen } of GESPRAECHSERGEBNISSE) {
  test(`6185: Gespraechsergebnis ${fall} eines gebundenen Auftrags -> Status ${status}, Traeger-Ende als endedAt, answeredAt und Fehlergrund wie heute, Minuten bis zum Traeger-Ende genau einmal gebucht`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const id = `call_6185_ergebnis_${status}`;
    await mitServer({ calls: [gebunden(id)] }, async ({ srv, el }) => {
      await srv.warteBis(t, () => el.gets().length >= EINMAL, [el.ereignisse]);
      const answeredAt = anrufIn(await srv.leseSpeicher(), id).answeredAt;
      await postStatus(srv, id, "completed");
      await srv.warteBis(t, () => srv.stdout.includes("[el-inbound] nachlauf gestartet"));
      const traegerEnde = anrufIn(await srv.leseSpeicher(), id).elNachlaufStartedAt;
      assert.ok(traegerEnde, "der Nachlauf hat begonnen");
      el.setzeAntwort(antwort);
      const stand = await srv.warteBis(t, meldungen > 0 ? abgeschlossen(srv, [id]) : geschlossenUndAbgerechnet(srv, id));
      const call = anrufIn(stand, id);
      assert.deepEqual(
        { status: call.status, endedAt: call.endedAt, answeredAt: call.answeredAt, grund: call.failureReason ?? null },
        { status, endedAt: traegerEnde, answeredAt, grund },
        "Endstatus, Traeger-Ende, Annahmezeit und Fehlergrund wie heute",
      );
      const minutenBisTraegerEnde = Math.ceil((Date.parse(traegerEnde) - Date.parse(answeredAt)) / MS_PER_MINUTE);
      assert.deepEqual((await srv.sql(MINUTEN_SQL, [id])).rows.map((zeile) => zeile.minuten), [minutenBisTraegerEnde], "genau eine Abrechnungsbuchung mit den Minuten bis zum Traeger-Ende");
      assert.equal(meldungenFuer(stand, id).length, meldungen, meldungen > 0 ? "Abschluss genau einmal" : KEINE_MELDUNG_OHNE_ZUSAMMENFASSUNG);
    });
  });
}

test("3303-K6: nicht angenommen, besetzt, vor dem Abheben abgebrochen -> failed mit Meldung wie heute, keine [el-uebergabe]-Zeile", { timeout: ZEITGRENZE_MS }, async (t) => {
  const faelle = ["no-answer", "busy", "canceled"].map((status) => ({ status, id: `call_3303_k6_${status}` }));
  await mitServer({ calls: faelle.map(({ id }) => ausgehend(id)) }, async ({ srv }) => {
    for (const { id, status } of faelle) await postStatus(srv, id, status);
    const stand = await srv.warteBis(t, abgeschlossen(srv, faelle.map(({ id }) => id)));
    for (const { id, status } of faelle) assert.equal(anrufIn(stand, id).status, "failed", status);
    assert.ok(!srv.stdout.includes("[el-uebergabe]"), srv.stdout);
  });
});

test("3303-K2e: Rueckfall eines ausgehenden Auftrags -> nur <Hangup/>, kein Fehlersatz, Anruf endet failed", { timeout: ZEITGRENZE_MS }, async (t) => {
  const faelle = [
    { call: gebunden("call_3303_k2e_jung", JUNG_GEBUNDEN_S), quelle: "dial_ende" },
    { call: abgehoben("call_3303_k2e_frist"), quelle: "frist" },
  ];
  const alt = gebunden("call_3303_k2e_alt", ALT_GEBUNDEN_S);
  await mitServer({ calls: [...faelle.map(({ call }) => call), alt], pollMs: LANGER_TAKT_MS }, async ({ srv }) => {
    for (const { call, quelle } of faelle) {
      const antwort = await postRueckfall(srv, call.id, quelle);
      assert.match(antwort, /<Hangup\s*\/>/, antwort);
      assert.doesNotMatch(antwort, /<Say|<Play|<Gather/, antwort);
      const nachRueckfall = anrufIn(await srv.leseSpeicher(), call.id);
      assert.equal(nachRueckfall.status, "failed", quelle);
      assert.equal(nachRueckfall.failureReason, GRUND_GESCHEITERT, quelle);
      assert.ok(nachRueckfall.endedAt, `${quelle}: die gescheiterte Uebergabe setzt einen Endzeitpunkt`);
      assert.equal(nachRueckfall.billedAt ?? null, null, `${quelle}: die gescheiterte Uebergabe beendet ohne Abrechnung`);
      await postStatus(srv, call.id, "completed");
      assert.equal(anrufIn(await srv.warteBis(t, abgerechnet(srv, call.id)), call.id).status, "failed", quelle);
    }
    assert.match(await postRueckfall(srv, alt.id, "dial_ende"), /<Hangup\s*\/>/);
    assert.equal(anrufIn(await srv.leseSpeicher(), alt.id).status, "active", "ein normal beendetes Gespraech bleibt fuer den Nachlauf offen");
  });
});

const nie = (name) => () => { throw new Error(`${name} darf auf diesem Weg nicht laufen`); };
const alsJson = (direktiven) => JSON.stringify(direktiven);

function miniStore(call) {
  const setzeEinmal = (feld) => (_id, wert) => Object.assign(call, { [feld]: call[feld] ?? wert });
  const endCallRecord = (_id, status) => Object.assign(call, { status });
  return { getCall: (id) => (id === call.id ? call : null), anrufHierBewacht: (id) => id === call.id && call.status === "active", markInboundElFallback: setzeEinmal("elFallbackAt"), recordFailureReason: setzeEinmal("failureReason"), endCallRecord, tenantContext: nie("tenantContext") };
}

function einmalWerfend(echt) {
  let geworfen = false;
  return (...args) => {
    if (geworfen) return echt(...args);
    geworfen = true;
    throw new Error("kaputt");
  };
}

async function rueckfallUeberRouter({ store, render = alsJson }, callId) {
  const app = express();
  app.use(
    makeVoiceRoutes({
      store,
      config: withConfigNamespaces({ skipTwilioSignatureCheck: true, publicUrl: "https://agent.test" }),
      voiceRender: { render },
      directiveSynth: { synthesizeDirectiveAudio: nie("synthesizeDirectiveAudio") },
      lifecycle: { reattachActiveCall: async () => ({ call: null, logUnknown: false }) },
      inboundBridges: { clearDeadlines: () => {} },
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const res = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/voice/el-rueckfall?callId=${callId}&quelle=frist`, { method: "POST" });
    assert.equal(res.status, HTTP_OK);
    return await res.text();
  } finally {
    server.close();
  }
}

const WURF_FAELLE = [
  { fall: "erstes render wirft", baue: (store) => ({ store, render: einmalWerfend(alsJson) }) },
  { fall: "Ende-Schreiben wirft einmal", baue: (store) => ({ store: { ...store, endCallRecord: einmalWerfend(store.endCallRecord) } }) },
  { fall: "Vermerk wirft immer", baue: (store) => ({ store: { ...store, markInboundElFallback: nie("markInboundElFallback") } }) },
];

test("3303-K2e: nach gescheiterter Uebergabe steht erst das Ende failed, dann genau ein Grund, ohne zweiten Schreibvorgang", async () => {
  const call = { id: "call_3303_folge", status: "active", provider: "telnyx", costProfile: OUTBOUND_EL, answeredAt: isoVor(FRISCH_S) };
  const store = miniStore(call);
  const schreibfolge = [];
  const mitschrift = (name) => (...werte) => {
    schreibfolge.push([name, ...werte]);
    return store[name](...werte);
  };
  const mitschreibend = { ...store, endCallRecord: mitschrift("endCallRecord"), recordFailureReason: mitschrift("recordFailureReason") };
  await rueckfallUeberRouter({ store: mitschreibend }, call.id);
  assert.deepEqual(schreibfolge, [
    ["endCallRecord", call.id, "failed"],
    ["recordFailureReason", call.id, GRUND_GESCHEITERT],
  ]);
});

for (const { fall, baue } of WURF_FAELLE) {
  test(`3303-K2e: Antwortbildung wirft (${fall}) -> trotzdem nur <Hangup/>, kein Fehlersatz, failed`, async () => {
    const call = { id: "call_3303_wurf", status: "active", provider: "telnyx", costProfile: OUTBOUND_EL, answeredAt: isoVor(FRISCH_S) };
    const antwort = await rueckfallUeberRouter(baue(miniStore(call)), call.id);
    assert.equal(antwort, alsJson([hangup()]));
    assert.equal(call.status, "failed");
  });
}

test("6759: scheitert das erste Ende-Schreiben im Rueckfall, vermerkt der Fehlerweg trotzdem Ende und Grund", async () => {
  const call = { id: "call_6759_wurf", status: "active", provider: "telnyx", costProfile: OUTBOUND_EL, answeredAt: isoVor(FRISCH_S) };
  const store = miniStore(call);
  await rueckfallUeberRouter({ store: { ...store, endCallRecord: einmalWerfend(store.endCallRecord) } }, call.id);
  assert.deepEqual([call.status, call.failureReason], ["failed", GRUND_GESCHEITERT]);
});
