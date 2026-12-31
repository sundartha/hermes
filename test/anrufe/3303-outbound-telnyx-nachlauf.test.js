import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import express from "express";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { billThunk } from "../../src/anrufe/eingang.ts";
import { makeVoiceRoutes } from "../../src/anrufe/routen/voice.ts";
import { hangup } from "../../src/begriffe/directives.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { seedCall, seedState, startTelnyxProvisioningMock } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, legeAnrufeAn, makePgTestStore, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { CONV_ID, isoVor, starteAnbieterAttrappe } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { neueAbrechnungsverfolgung } from "../helpers/abrechnungsverfolgung.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { speichernDesEndes, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { geschriebeneZeilen, protokolliereTranskript, transkriptGeschlossen } from "./transkript-protokoll.js";
import { ERSTER_ABRUF_NACH_MS } from "./welt-nach-auflegen.js";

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
const HTTP_OK = 200;
const KURZFASSUNG_VON_ELEVENLABS = "Termin am Donnerstag um 10 Uhr vereinbart.";
const ZEILEN = ["Guten Tag, hier spricht ein KI-Assistent im Auftrag von Jonas Beispiel.", "Donnerstag um zehn passt."];
const EL_KOSTEN_USD = 0.12;
const GESPRAECH_S = 60;

const GESPRAECH_FERTIG = Object.freeze({
  conversation_id: CONV_ID,
  status: "done",
  transcript: [{ role: "agent", message: ZEILEN[0] }, { role: "user", message: ZEILEN[1] }],
  analysis: { call_successful: "success", transcript_summary: KURZFASSUNG_VON_ELEVENLABS, data_collection_results: { appointment_date: { value: "Donnerstag" }, next_steps: { value: "Termin am Donnerstag um 10 Uhr eintragen" } } },
  metadata: { call_duration_secs: GESPRAECH_S, cost_fiat: EL_KOSTEN_USD, phone_call: { direction: "inbound", call_id: "sip_3303" } },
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
  const srv = await starteHermesAufTestdatenbank({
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

const standWenn = (srv, passt) => async () => {
  const stand = await srv.leseSpeicher();
  return passt(stand) && stand;
};
const abgerechnet = (srv, id) => standWenn(srv, (stand) => Boolean(anrufIn(stand, id)?.billedAt));
const abgeschlossen = (srv, ids) => standWenn(srv, (stand) => ids.every((id) => anrufIn(stand, id)?.billedAt && meldungenFuer(stand, id).length > 0));
const geschlossenUndAbgerechnet = (srv, id) => async () => {
  if (!(await transkriptGeschlossen(srv.sql, id))) return false;
  const stand = await srv.leseSpeicher();
  return Boolean(anrufIn(stand, id)?.billedAt) && stand;
};
const KEINE_MELDUNG_OHNE_ZUSAMMENFASSUNG = "Zusammenfassungen aus: keine Meldung, auch nicht mit der Kurzfassung von ElevenLabs";

const post = (srv, pfad, felder = {}) =>
  abrufMitFrist(`${srv.localUrl}${pfad}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(felder).toString() });
const postStatus = (srv, id, status) => post(srv, `/voice/status?callId=${id}`, { CallStatus: status });
const postRueckfall = async (srv, id, quelle) => (await post(srv, `/voice/el-rueckfall?${new URLSearchParams({ callId: id, quelle })}`)).text();

async function pruefeGesichertesGespraech({ t, srv, meldungen = 0 }, stand, id) {
  const call = anrufIn(stand, id);
  assert.equal(call.summary, null, "die Kurzfassung von ElevenLabs steht nicht am Anruf");
  assert.equal(call.result, null, "ohne Bewertung durch Hermes steht am Anruf kein Ergebnis");
  assert.deepEqual((await geschriebeneZeilen(srv.sql, id)).map((zeile) => zeile.text), ZEILEN, "die Gespraechszeilen sind gesichert");
  await srv.warteBis(t, () => transkriptGeschlossen(srv.sql, id));
  assert.deepEqual(anrufIn(await srv.leseSpeicher(), id).transcript, [], "nach dem Abschluss ist das Transkript geloescht");
  assert.deepEqual(stand.actionItems.filter((aufgabe) => aufgabe.callId === id), [], "aus dem naechsten Schritt von ElevenLabs entsteht keine Aufgabe");
  assert.equal(call.sipCallId ?? null, null, "kein telnyx_sip-Join-Schluessel");
  assert.equal(meldungenFuer(stand, id).length, meldungen, meldungen > 0 ? "Abschluss genau einmal" : KEINE_MELDUNG_OHNE_ZUSAMMENFASSUNG);
}

test("3303-K3: /voice/status completed eines gebundenen Auftrags -> Gespraech ohne Text von ElevenLabs gesichert, completed, Abschluss genau einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  const id = "call_3303_k3";
  await mitServer({ calls: [gebunden(id)] }, async ({ srv, el }) => {
    await srv.warteBis(t, () => el.gets().length >= EINMAL, [el.ereignisse]);
    await postStatus(srv, id, "completed");
    el.setzeAntwort(GESPRAECH_FERTIG);
    await uhrVorstellen(srv, ERSTER_ABRUF_NACH_MS);
    const stand = await srv.warteBis(t, geschlossenUndAbgerechnet(srv, id));
    assert.equal(anrufIn(stand, id).status, "completed");
    await pruefeGesichertesGespraech({ t, srv }, stand, id);

    await postStatus(srv, id, "completed");
    await srv.hintergrund.abwarten();
    assert.equal(anrufIn(await srv.leseSpeicher(), id).billedAt, anrufIn(stand, id).billedAt);
    assert.equal(await buchungenFuer(srv, id), EINMAL, "Abschluss genau einmal: eine Abrechnungsbuchung");
    assert.equal(meldungenFuer(await srv.leseSpeicher(), id).length, 0, KEINE_MELDUNG_OHNE_ZUSAMMENFASSUNG);
  });
});

test("3303-K10: bricht der Kunde ein laufendes Gespraech ab, wird die Leitung genau einmal beendet, das Gespraech gesichert und der Anruf genau einmal als cancelled abgeschlossen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const id = "call_3303_k10";
  await mitServer({ calls: [gebunden(id)], pollMs: LANGER_TAKT_MS }, async ({ srv, el, telnyx }) => {
    await srv.warteBis(t, () => el.gets().length >= EINMAL, [el.ereignisse]);
    el.setzeAntwort(GESPRAECH_FERTIG);
    const res = await abrufMitFrist(`${srv.localUrl}/api/calls/${id}/cancel`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.deepEqual(await res.json(), { status: "cancelled" });
    await uhrVorstellen(srv, ERSTER_ABRUF_NACH_MS);
    await srv.warteBis(t, abgeschlossen(srv, [id]));
    const stand = await srv.warteBis(t, geschlossenUndAbgerechnet(srv, id));
    assert.equal(anrufIn(stand, id).status, "cancelled");
    assert.equal(telnyx.requests.filter((anfrage) => anfrage.method === "POST" && anfrage.path.endsWith(`/Calls/v3:${id}`)).length, EINMAL);
    assert.equal(el.deletes().length, 0);
    await pruefeGesichertesGespraech({ t, srv, meldungen: EINMAL }, stand, id);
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
    const gemeldetesEnde = await abbruch.json();
    assert.equal(meldung.status, HTTP_OK);
    await meldung.text();
    await uhrVorstellen(srv, ERSTER_ABRUF_NACH_MS);
    const stand = await srv.warteBis(t, geschlossenUndAbgerechnet(srv, id));
    const call = anrufIn(stand, id);
    assert.deepEqual(gemeldetesEnde, { status: call.status }, "der Abbruch nennt das Ende, das wirklich gilt");
    assert.ok([ENDE_DURCH_ABBRUCH, ENDE_DURCH_ANBIETER].includes(call.status), `der Anruf endet mit dem Status eines der beiden Enden, nicht ${call.status}`);
    assert.ok(call.endedAt, "der Anruf hat einen Endzeitpunkt");
    assert.ok(call.billedAt, "der Anruf ist abgerechnet (billedAt gesetzt)");
    assert.equal(await buchungenFuer(srv, id), EINMAL, "genau eine Abrechnungsbuchung des Anrufs, nicht eine je Ende");
    const erwartetesAuflegen = call.status === ENDE_DURCH_ABBRUCH ? EINMAL : 0;
    assert.equal(auflegenFuer(telnyx, id).length, erwartetesAuflegen, "aufgelegt wird nur vom gewinnenden Abbruch, und dann genau einmal");
    await postStatus(srv, id, ENDE_DURCH_ANBIETER);
    await srv.hintergrund.abwarten();
    const danach = anrufIn(await srv.leseSpeicher(), id);
    assert.deepEqual([danach.status, danach.endedAt, danach.billedAt], [call.status, call.endedAt, call.billedAt], "ein spaeteres Ende ueberschreibt das erste nicht");
    assert.equal(await buchungenFuer(srv, id), EINMAL, "auch danach genau eine Abrechnungsbuchung");
  });
});

const MS_PER_MINUTE = 60_000;
const MINUTEN_SQL = "SELECT quantity::int AS minuten FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'";
const GESPRAECHSERGEBNISSE = [
  { fall: "fertig", antwort: GESPRAECH_FERTIG, id: "call_6185_ergebnis_fertig" },
  { fall: "vom Anbieter nach dem Abheben abgebrochen", antwort: { ...GESPRAECH_FERTIG, status: "failed" }, id: "call_6185_ergebnis_abgebrochen" },
];

for (const { fall, antwort, id } of GESPRAECHSERGEBNISSE) {
  test(`6185: Gespraechsergebnis ${fall} nach dem Auflegen eines gebundenen Auftrags -> der Anruf bleibt completed mit dem Traeger-Ende als endedAt, Minuten bis zum Traeger-Ende genau einmal gebucht`, { timeout: ZEITGRENZE_MS }, async (t) => {
    await mitServer({ calls: [gebunden(id)] }, async ({ srv, el }) => {
      await srv.warteBis(t, () => el.gets().length >= EINMAL, [el.ereignisse]);
      const answeredAt = anrufIn(await srv.leseSpeicher(), id).answeredAt;
      await postStatus(srv, id, "completed");
      const beendet = await srv.warteBis(t, abgerechnet(srv, id));
      const traegerEnde = anrufIn(beendet, id).endedAt;
      el.setzeAntwort(antwort);
      await uhrVorstellen(srv, ERSTER_ABRUF_NACH_MS);
      const stand = await srv.warteBis(t, geschlossenUndAbgerechnet(srv, id));
      const call = anrufIn(stand, id);
      assert.deepEqual(
        { status: call.status, endedAt: call.endedAt, answeredAt: call.answeredAt, grund: call.failureReason ?? null },
        { status: "completed", endedAt: traegerEnde, answeredAt, grund: null },
        "das Gespraechsergebnis aendert nichts am schon gespeicherten Ende",
      );
      const minutenBisTraegerEnde = Math.ceil((Date.parse(traegerEnde) - Date.parse(answeredAt)) / MS_PER_MINUTE);
      assert.deepEqual((await srv.sql(MINUTEN_SQL, [id])).rows.map((zeile) => zeile.minuten), [minutenBisTraegerEnde], "genau eine Abrechnungsbuchung mit den Minuten bis zum Traeger-Ende");
      assert.equal(meldungenFuer(stand, id).length, 0, KEINE_MELDUNG_OHNE_ZUSAMMENFASSUNG);
    });
  });
}

test("3303-K6: nimmt niemand ab, ist besetzt oder wird vor dem Abheben abgebrochen, endet der Anruf als failed, und der Kunde bekommt eine Meldung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const faelle = ["no-answer", "busy", "canceled"].map((status) => ({ status, id: `call_3303_k6_${status}` }));
  await mitServer({ calls: faelle.map(({ id }) => ausgehend(id)) }, async ({ srv }) => {
    for (const { id, status } of faelle) await postStatus(srv, id, status);
    const stand = await srv.warteBis(t, abgeschlossen(srv, faelle.map(({ id }) => id)));
    for (const { id, status } of faelle) assert.equal(anrufIn(stand, id).status, "failed", status);
  });
});

function nurAuflegen(antwort) {
  assert.match(antwort, /<Hangup\s*\/>/, antwort);
  assert.doesNotMatch(antwort, /<Say|<Play|<Gather/, antwort);
}

test("3303-K2e: Rueckfall eines ausgehenden Auftrags", { timeout: ZEITGRENZE_MS }, async (ctx) => {
  const jung = gebunden("call_3303_k2e_jung", JUNG_GEBUNDEN_S);
  const nieGebunden = abgehoben("call_3303_k2e_frist");
  const alt = gebunden("call_3303_k2e_alt", ALT_GEBUNDEN_S);
  const endeScheitert = abgehoben("call_3303_k2e_ende");
  const vermerkScheitert = abgehoben("call_3303_k2e_vermerk");
  const calls = [jung, nieGebunden, alt, endeScheitert, vermerkScheitert];

  await mitServer({ calls, pollMs: LANGER_TAKT_MS }, async ({ srv }) => {
    const gescheitertBeendet = async (id) => {
      const { status, failureReason, endedAt } = anrufIn(await srv.leseSpeicher(), id);
      assert.deepEqual({ status, failureReason, beendet: Boolean(endedAt) }, { status: "failed", failureReason: "el_uebergabe_gescheitert", beendet: true });
    };

    for (const { fall, call, quelle } of [
      { fall: "endet das Gespraech gleich nach der Uebergabe", call: jung, quelle: "dial_ende" },
      { fall: "kommt bis zur Frist kein Gespraech zustande", call: nieGebunden, quelle: "frist" },
    ])
      await ctx.test(`${fall}, wird ohne Ansage aufgelegt, und der Anruf ist failed, auch wenn Telnyx spaeter completed meldet`, { timeout: ZEITGRENZE_MS }, async (t) => {
        nurAuflegen(await postRueckfall(srv, call.id, quelle));
        await gescheitertBeendet(call.id);
        await srv.warteBis(t, abgerechnet(srv, call.id));
        await postStatus(srv, call.id, "completed");
        await gescheitertBeendet(call.id);
      });

    await ctx.test("endet ein laengeres Gespraech normal, wird aufgelegt, und der Anruf bleibt fuer den Nachlauf offen", async () => {
      nurAuflegen(await postRueckfall(srv, alt.id, "dial_ende"));
      assert.equal(anrufIn(await srv.leseSpeicher(), alt.id).status, "active");
    });

    await ctx.test("6759: scheitert das erste Speichern des Endes, wird trotzdem ohne Ansage aufgelegt, und Ende und Grund stehen am Anruf", async (t) => {
      const stoerung = await stoereDatenbank(t, srv.sql, { ...speichernDesEndes(endeScheitert.id), hoechstens: 1 });
      nurAuflegen(await postRueckfall(srv, endeScheitert.id, "frist"));
      await stoerung.beheben();
      await gescheitertBeendet(endeScheitert.id);
    });

    await ctx.test("scheitert der Vermerk des Rueckfalls, wird trotzdem ohne Ansage aufgelegt, und der Anruf ist failed", async (t) => {
      const stoerung = await stoereDatenbank(t, srv.sql, { tabelle: "call", bei: "UPDATE", wenn: `NEW.id = '${vermerkScheitert.id}' AND OLD.el_fallback_at IS NULL AND NEW.el_fallback_at IS NOT NULL` });
      nurAuflegen(await postRueckfall(srv, vermerkScheitert.id, "frist"));
      await stoerung.beheben();
      assert.equal(anrufIn(await srv.leseSpeicher(), vermerkScheitert.id).status, "failed");
    });
  });
});

const nie = (name) => () => { throw new Error(`${name} darf auf diesem Weg nicht laufen`); };
const alsJson = (direktiven) => JSON.stringify(direktiven);

function einmalWerfend(echt) {
  let geworfen = false;
  return (...args) => {
    if (geworfen) return echt(...args);
    geworfen = true;
    throw new Error("kaputt");
  };
}

async function rueckfallUeberRouter({ store, render }, callId) {
  const app = express();
  app.use(
    makeVoiceRoutes({
      store,
      config: withConfigNamespaces({ skipTwilioSignatureCheck: true, publicUrl: "https://agent.test" }),
      voiceRender: { render },
      directiveSynth: { synthesizeDirectiveAudio: nie("synthesizeDirectiveAudio") },
      lifecycle: { reattachActiveCall: async () => ({ call: null, logUnknown: false }) },
      inboundBridges: { clearDeadlines: () => {} },
      terminateAndBillCall: neueAbrechnungsverfolgung().terminateAndBillCall,
      billThunk,
      finishCall: () => {},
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


test("3303-K2e: laesst sich die Antwort auf den Rueckfall nicht bilden, wird trotzdem nur aufgelegt, und der Anruf ist failed", async () => {
  const { store, db } = await makePgTestStore();
  const answeredAt = isoVor(FRISCH_S);
  await legeAnrufeAn(db, [{ id: "call_3303_wurf", tenantId: BOOTSTRAP_TENANT_ID, status: "active", direction: "outbound", provider: "telnyx", costProfile: OUTBOUND_EL, startedAt: answeredAt, answeredAt, from: "+4930555000300", to: "+4915112349933" }]);
  const antwort = await rueckfallUeberRouter({ store, render: einmalWerfend(alsJson) }, "call_3303_wurf");
  assert.equal(antwort, alsJson([hangup()]));
  assert.equal((await store.leseCallUngebunden("call_3303_wurf")).status, "failed");
});
