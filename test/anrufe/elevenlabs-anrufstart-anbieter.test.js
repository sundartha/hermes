import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import {
  TELNYX_TEST_OWNER_NUMBER,
  TELNYX_TEST_PEER_NUMBER,
  mcpPost,
  readToolResult,
  seedState,
  toolCall,
} from "../helpers.js";
import { CONVERSATION_DONE_WITH_ANALYSIS, ERROR_ENVELOPES } from "../fixtures/elevenlabs-conversations.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { beinLegtAuf, starteSchaltbarenAnbieter } from "../gemeinsam/vorspann-fahrzeug.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { calleeVon, elVon } from "./el-bein-attrappe.js";
import { initInhaltAufPglite } from "./init-inhalt-pglite.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;

const HTTP_SERVER_ERROR = 500;
const HTTP_BAD_GATEWAY = 502;
const STARTS_NACH_ERHOLUNG = 2;
const DOMESTIC_TARIFF_CENTS = "20";
const KEINE_CENT = 0;
const MINUTEN_SQL = "SELECT quantity::int AS minuten FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'";
const AUDIO_BYTES = 200_000;
const TTS_PFAD = "/v1/text-to-speech/";
const KONVERSATION_PFAD = "/v1/convai/conversations/";
const WAHL_PFAD = "/v2/calls";
const KENNUNG = "anrufstart";

const PROVIDER_SUMMARY = CONVERSATION_DONE_WITH_ANALYSIS.analysis.transcript_summary;
const TRANSCRIPT_LINE = CONVERSATION_DONE_WITH_ANALYSIS.transcript.find((zeile) => zeile.role === "user").message;
const PROVIDER_ERROR_ENVELOPE = ERROR_ENVELOPES.unauthorizedBadKey;
const PROVIDER_ERROR_MARKER = PROVIDER_ERROR_ENVELOPE.body.detail.message;

const OBJECTIVE = "Termin am Donnerstag vereinbaren (EL-START)";

const RESULT_POLL_MS = "150";

function seedOwner(tenantOverrides = {}) {
  return seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ...tenantOverrides }],
  });
}

function placeCall(srv, identity, auftrag = {}) {
  return abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(identity ? { "X-Internal-Identity": identity } : {}),
    },
    body: JSON.stringify({ to: TELNYX_TEST_PEER_NUMBER, objective: OBJECTIVE, opening_sentence: satzAusAuftrag(OBJECTIVE), ...auftrag }),
  });
}

function antworteJson(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

function anbieterVerhalten({ modus, befehle, wahlen }) {
  return (req, res) => {
    let roh = "";
    req.on("data", (stueck) => (roh += stueck));
    req.on("end", () => {
      if (req.url.startsWith(TTS_PFAD)) {
        res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
        return res.end(Buffer.alloc(AUDIO_BYTES, 1));
      }
      if (req.url.startsWith(KONVERSATION_PFAD)) return antworteJson(res, HTTP_OK, CONVERSATION_DONE_WITH_ANALYSIS);
      if (req.url !== WAHL_PFAD) return antworteJson(res, HTTP_OK, { data: { result: "ok" } });
      const befehl = JSON.parse(roh).command_id;
      befehle.push(befehl);
      wahlen.emit("aenderung", "wahl");
      if (modus.wahl === "fehler") return antworteJson(res, PROVIDER_ERROR_ENVELOPE.httpStatus, PROVIDER_ERROR_ENVELOPE.body);
      if (modus.wahl === "abbruch") return res.socket.destroy();
      const callId = befehl.replace(/^vorspann-/, "").replace(/-el$/, "");
      const kennung = befehl.endsWith("-el") ? elVon(callId) : calleeVon(callId);
      return antworteJson(res, HTTP_OK, { data: { call_control_id: kennung, result: "ok" } });
    });
  };
}

const RESERVE_VERLAUF_ANLEGEN = [
  "CREATE TABLE reserve_verlauf (nr SERIAL PRIMARY KEY, call_id TEXT NOT NULL, vorgang TEXT NOT NULL, cents BIGINT NOT NULL)",
  `CREATE FUNCTION reserve_verlauf_merken() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
  BEGIN
    INSERT INTO reserve_verlauf (call_id, vorgang, cents) VALUES (COALESCE(NEW.call_id, OLD.call_id), TG_OP, COALESCE(NEW.cents, OLD.cents));
    RETURN NULL;
  END $$`,
  "CREATE TRIGGER reserve_verlauf_merken AFTER INSERT OR DELETE ON budget_reservierung FOR EACH ROW EXECUTE FUNCTION reserve_verlauf_merken()",
];
const RESERVE_VERLAUF_SQL = "SELECT vorgang, cents::int AS cents FROM reserve_verlauf WHERE call_id = $1 ORDER BY nr";

async function starteMitReserveVerlauf(optionen) {
  const srv = await starteHermesAufPglite(optionen);
  try {
    for (const anweisung of RESERVE_VERLAUF_ANLEGEN) await srv.sql(anweisung);
    return srv;
  } catch (fehler) {
    await srv.stop();
    throw fehler;
  }
}

async function reserveVon(srv, callId) {
  const verlauf = (await srv.sql(RESERVE_VERLAUF_SQL, [callId])).rows;
  return { reserveCents: verlauf.find((zeile) => zeile.vorgang === "INSERT")?.cents };
}

async function leseMitReserve(srv) {
  const stand = await srv.leseSpeicher();
  const calls = [];
  for (const call of stand.calls) calls.push({ ...call, ...(await reserveVon(srv, call.id)) });
  return { ...stand, calls };
}

const speicherStandBis = (t, srv, genug) =>
  srv.warteBis(t, async () => {
    const stand = await leseMitReserve(srv);
    return genug(stand) && stand;
  });

async function withAnbieter(options, run) {
  const modus = { wahl: "ok", setze: (wahl) => Object.assign(modus, { wahl }) };
  const befehle = [];
  const wahlen = new EventEmitter();
  const anbieter = await starteSchaltbarenAnbieter(anbieterVerhalten({ modus, befehle, wahlen }), KENNUNG, [BOOTSTRAP_TENANT_ID]);
  const srv = await starteMitReserveVerlauf({
    env: { ...anbieter.env, ELEVENLABS_RESULT_POLL_MS: RESULT_POLL_MS, ...options.env },
    seed: options.seed,
    ownerNumber: options.ownerNumber,
  });
  try {
    return await run({ srv, modus, befehle, wahlen });
  } finally {
    await srv.stop();
    await anbieter.close();
  }
}

async function sendeEreignis(srv, { callId, typ, bein, status }) {
  const payload = { call_control_id: bein, ...(status ? { status } : {}) };
  const ereignis = { data: { id: `evt-start-${typ}-${bein}`, event_type: typ, payload } };
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(ereignis),
  });
  assert.equal(antwort.status, HTTP_OK);
}

async function gebrueckterAnruf(t, { srv, befehle, wahlen }) {
  const res = await placeCall(srv);
  assert.equal(res.status, HTTP_OK, "Vorbedingung: der Anruf muss ueberhaupt starten");
  const { callId } = await res.json();
  await initInhaltAufPglite(srv, { callId, agentId: `agent_${KENNUNG}` });
  await srv.warteBis(t, () => befehle.some((befehl) => befehl.endsWith("-el")), [wahlen]);
  await sendeEreignis(srv, { callId, typ: "call.playback.ended", bein: calleeVon(callId), status: "completed" });
  await sendeEreignis(srv, { callId, typ: "call.answered", bein: elVon(callId) });
  const gebrueckt = (stand) => stand.calls.some((call) => call.id === callId && call.bridgedAt);
  await speicherStandBis(t, srv, gebrueckt);
  await beinLegtAuf(srv, callId);
  return callId;
}

test("EL-START T3: beendetes Anbieter-Gespraech -> Transkript und Zusammenfassung so im Store, dass get_call_result sie liefert", { timeout: ZEITGRENZE_MS }, async (ctx) => {
  await withAnbieter(
    {
      env: { VOICE_TARIFF_DOMESTIC_CENTS: DOMESTIC_TARIFF_CENTS },
      seed: seedOwner(),
      ownerNumber: TELNYX_TEST_OWNER_NUMBER,
    },
    async (laufzeit) => {
      const { srv } = laufzeit;
      const callId = await gebrueckterAnruf(ctx, laufzeit);

      const stand = await speicherStandBis(
        ctx,
        srv,
        (state) => state.calls.some((call) => call.id === callId && call.status !== "active" && call.billedAt),
      );
      const call = stand.calls.find((eintrag) => eintrag.id === callId);

      await ctx.test("Bedingung 1: der Call verlaesst 'active'", () => {
        assert.notEqual(call.status, "active");
      });
      await ctx.test("Bedingung 2: transcript ist ein Array", () => {
        assert.ok(Array.isArray(call.transcript), `transcript=${JSON.stringify(call.transcript)}`);
      });
      await ctx.test("die Zusammenfassung des Anbieters steht am Call", () => {
        assert.equal(call.summary, PROVIDER_SUMMARY);
      });

      await ctx.test("get_call_result liefert sie - und NICHT das Roh-Transkript", async () => {
        const antwort = await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("get_call_result", { call_id: callId, language: "de" }));
        const text = (await readToolResult(antwort)).content[0].text;
        const ergebnis = JSON.parse(text);
        assert.equal(ergebnis.result_pending, true, `ohne Ergebnis meldet get_call_result result_pending: ${text}`);
        assert.equal(ergebnis.result_summary, null, `ohne Ergebnis ist result_summary leer: ${text}`);
        assert.ok(!text.includes(PROVIDER_SUMMARY), `ohne Ergebnis zeigt get_call_result die vorlaeufige Zusammenfassung des Anbieters nicht: ${text}`);
        assert.ok(!text.includes(TRANSCRIPT_LINE), "das Roh-Transkript darf NIE nach aussen (Datensparsamkeit)");
      });

      const nachBuchung = await speicherStandBis(
        ctx,
        srv,
        (state) => state.calls.some((eintrag) => eintrag.id === callId && eintrag.billedAt),
      );

      await ctx.test("Positiv-Kontrolle: die Buchungskette ist gelaufen, und dieses Leg ist bepreist", () => {
        const abgerechnet = nachBuchung.calls.find((eintrag) => eintrag.id === callId);
        assert.ok(abgerechnet.billedAt, "der Erfolgspfad erreicht den EINEN Beender (terminateAndBillCall) gar nicht erst");
        assert.equal(abgerechnet.reserveCents, undefined, "der Anrufstart legt keine Budget-Reserve in budget_reservierung an");
      });

      await ctx.test("der Erfolgspfad bucht die Sprachminuten des Tenants, aber keine Cent-Schätzung", async () => {
        const { rows } = await srv.sql(MINUTEN_SQL, [callId]);
        assert.equal(rows.length, 1, `ein gelungener ElevenLabs-Anruf bucht genau ein Ereignis voice_minute: ${JSON.stringify(rows)}`);
        assert.ok(rows[0].minuten >= 1, `das Ereignis voice_minute trägt mindestens eine Minute: ${JSON.stringify(rows)}`);
        const gebucht = nachBuchung.usage?.[BOOTSTRAP_TENANT_ID]?.costCents;
        assert.equal(gebucht, KEINE_CENT, `beim Auflegen wird keine Cent-Schätzung gebucht (usage[${BOOTSTRAP_TENANT_ID}].costCents=${JSON.stringify(gebucht)})`);
      });
    },
  );
});

test("EL-START T4 (a): Anbieter antwortet mit Fehler -> sauberes Ende ohne Reserve, Tenant nicht blockiert", { timeout: ZEITGRENZE_MS }, async (ctx) => {
  await withAnbieter(
    {
      env: { VOICE_TARIFF_DOMESTIC_CENTS: DOMESTIC_TARIFF_CENTS },
      seed: seedOwner(),
      ownerNumber: TELNYX_TEST_OWNER_NUMBER,
    },
    async ({ srv, modus, befehle }) => {
      modus.setze("fehler");
      const res = await placeCall(srv);
      const antwort = await res.json();

      await ctx.test("502 und KEINE rohe Anbieter-Meldung an den Aufrufer", () => {
        assert.equal(
          res.status,
          HTTP_BAD_GATEWAY,
          "eine echte HTTP-Ablehnung des Anbieters traegt providerStatus -> 502 (Muster Telnyx-Adapter)",
        );
        const roh = JSON.stringify(antwort);
        assert.ok(!roh.includes(PROVIDER_ERROR_MARKER), `Anbieter-Rumpf durchgereicht: ${roh}`);
        assert.ok(!roh.includes("test-key-"), "Schluessel in der Antwort");
        assert.ok(!roh.includes("KEYtest-"), "Schluessel in der Antwort");
      });

      const stand = await speicherStandBis(
        ctx,
        srv,
        (state) => state.calls.some((call) => call.goal === OBJECTIVE && call.status === "failed"),
      );

      await ctx.test("genau EIN Call-Datensatz, Status failed, keine Reserve", () => {
        const eigene = stand.calls.filter((call) => call.goal === OBJECTIVE);
        assert.equal(eigene.length, 1, "kein Retry/Doppel-Anlegen");
        assert.equal(eigene[0].status, "failed");
        assert.equal(eigene[0].reserveCents, undefined, "der Anrufstart legt keine Budget-Reserve an");
        assert.equal(eigene[0].elevenlabsConversationId ?? null, null, "keine halbe Kennung");
      });

      await ctx.test("danach geht ein neuer Anruf desselben Tenants sofort wieder", async () => {
        modus.setze("ok");
        const zweiter = await placeCall(srv);
        assert.equal(zweiter.status, HTTP_OK, await zweiter.text());
        assert.equal(befehle.length, STARTS_NACH_ERHOLUNG, "die zweite Wahl erreicht den Anbieter");
      });
    },
  );
});

test("EL-START T4 (b): Anbieter bricht die Verbindung ab -> 500, Call failed, keine Kennung am Call", { timeout: ZEITGRENZE_MS }, async (ctx) => {
  await withAnbieter(
    {
      env: { VOICE_TARIFF_DOMESTIC_CENTS: DOMESTIC_TARIFF_CENTS },
      seed: seedOwner(),
      ownerNumber: TELNYX_TEST_OWNER_NUMBER,
    },
    async ({ srv, modus, befehle }) => {
      modus.setze("abbruch");
      const res = await placeCall(srv);

      await ctx.test("die Wahl hat den Anbieter erreicht (Positiv-Kontrolle)", () => {
        assert.equal(befehle.length, 1);
      });

      await ctx.test("500 (ein Transportfehler traegt keinen providerStatus)", async () => {
        assert.equal(res.status, HTTP_SERVER_ERROR, await res.text());
      });

      const stand = await speicherStandBis(
        ctx,
        srv,
        (state) => state.calls.some((call) => call.goal === OBJECTIVE && call.status === "failed"),
      );

      await ctx.test("Call failed, keine Reserve, keine conversation_id", () => {
        const eigene = stand.calls.filter((call) => call.goal === OBJECTIVE);
        assert.equal(eigene.length, 1);
        assert.equal(eigene[0].status, "failed");
        assert.equal(eigene[0].reserveCents, undefined, "der Anrufstart legt keine Budget-Reserve an");
        assert.equal(eigene[0].elevenlabsConversationId ?? null, null);
      });
    },
  );
});
