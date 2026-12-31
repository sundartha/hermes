import assert from "node:assert/strict";
import test from "node:test";

import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makeTelnyxSigner, nowSeconds, EL_INBOUND_ACCESS_BOOT_ENV } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { mitZweiHermesAufPostgres, postgresVorhanden } from "./hermes-mit-postgres.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const AUDIO = Buffer.alloc(200_000, 0xab);
const CALLEE_BEIN = "cc_callee_zustand";
const EL_BEIN = "cc_el_zustand";
const AGENT_ID = "agent_pg";
const INIT_TOKEN = EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN;
const ZUSTAND_SQL = "SELECT count(*)::int AS anzahl FROM vorspann_zustand WHERE call_id = $1";

const beinFuer = (roh) => (roh.includes("-el\"") ? EL_BEIN : CALLEE_BEIN);

function starteAnbieter(verhaltenJeZiel) {
  const wahlVon = (anfrage) => verhaltenJeZiel[anfrage.to]?.(anfrage);
  const wiedergaben = [];
  const anfrageVon = (anfrage) =>
    new Promise((fertig) => {
      const teile = [];
      anfrage.on("data", (stueck) => teile.push(stueck));
      anfrage.on("end", () => fertig(Buffer.concat(teile).toString()));
    });
  const server = starteAttrappe(async (anfrage, antwort) => {
    const roh = await anfrageVon(anfrage);
    if (anfrage.url.startsWith("/v1/text-to-speech/")) {
      antwort.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
      return antwort.end(AUDIO);
    }
    if (anfrage.url.endsWith("/actions/playback_start")) wiedergaben.push(JSON.parse(roh));
    const wahl = anfrage.url === "/v2/calls" ? await wahlVon(JSON.parse(roh)) : undefined;
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    antwort.end(JSON.stringify({ data: { sid: "v3:zustand", result: "ok", call_control_id: wahl === "ohne" ? undefined : beinFuer(roh) } }));
  });
  return server.then((attrappe) => ({ attrappe, wiedergaben }));
}

function ereignis(signer, srv, { callId, art: eventType }) {
  const rumpf = JSON.stringify({
    data: { id: `evt-${eventType}-${callId}`, event_type: eventType, payload: { call_control_id: CALLEE_BEIN, status: "ok" } },
  });
  const zeitstempel = String(nowSeconds());
  return abrufMitFrist(`${srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "telnyx-signature-ed25519": signer.sign(zeitstempel, rumpf), "telnyx-timestamp": zeitstempel },
    body: rumpf,
  });
}

const platziere = (srv, ziel) =>
  abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: ziel, objective: "Termin am Donnerstag vereinbaren", opening_sentence: satzAusAuftrag("Termin am Donnerstag vereinbaren") }),
  });

async function init(srv, sql, callId) {
  const { rows } = await sql("SELECT stream_token, from_e164 FROM call WHERE id = $1", [callId]);
  const antwort = await abrufMitFrist(`${srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: INIT_TOKEN },
    body: JSON.stringify({
      agent_id: AGENT_ID,
      conversation_id: `conv_${callId}`,
      called_number: rows[0].from_e164,
      sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: rows[0].stream_token },
    }),
  });
  return { status: antwort.status, json: await antwort.json() };
}

const callIdVon = async (sql, ziel) => {
  const { rows } = await sql("SELECT id FROM call WHERE to_e164 = $1", [ziel]);
  assert.equal(rows.length, 1);
  return rows[0].id;
};

const zustandszeilen = async (sql, callId) => (await sql(ZUSTAND_SQL, [callId])).rows[0].anzahl;

const ZIEL_ABGELAUFEN = "+4915112399002";
const ZIEL_OHNE_KENNUNG = "+4915112399003";
const ZIEL_ABBRUCH = "+4915112399004";

test("Vorspann-Zustand zwischen zwei Instanzen von Hermes", { timeout: ZEITGRENZE_MS }, async (ctx) => {
  if (!postgresVorhanden()) return;
  const wahlBegonnen = Promise.withResolvers();
  const wahlFrei = Promise.withResolvers();
  const signer = makeTelnyxSigner();
  const { attrappe, wiedergaben } = await starteAnbieter({
    [ZIEL_OHNE_KENNUNG]: () => "ohne",
    [ZIEL_ABBRUCH]: async ({ command_id: kennung }) => {
      wahlBegonnen.resolve(kennung.replace(/^vorspann-/, ""));
      await wahlFrei.promise;
    },
  });
  ctx.after(() => attrappe.close());
  const env = {
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    ELEVENLABS_API_BASE: attrappe.url,
    TELNYX_API_BASE: attrappe.url,
  };

  await mitZweiHermesAufPostgres(ctx, { env, aenderungen: true }, async ({ a, b, sql, aenderungen }) => {
    await ctx.test("Ist der Zustand abgelaufen, gilt auf keiner Instanz mehr ein Vorspann als gesprochen, und der Agent eröffnet selbst", async (t) => {
      assert.equal((await platziere(a, ZIEL_ABGELAUFEN)).status, HTTP_OK);
      const callId = await callIdVon(sql, ZIEL_ABGELAUFEN);
      assert.equal((await ereignis(signer, a, { callId, art: "call.answered" })).status, HTTP_OK);
      await warteBis(t, { quellen: [aenderungen, attrappe.ereignisse, a.ereignisse] }, () => wiedergaben.length === 1);
      const { rowCount } = await sql("UPDATE vorspann_zustand SET expires_at = now() - interval '1 second' WHERE call_id = $1", [callId]);
      assert.equal(rowCount, 1, "Vorbedingung: der Vorspann hatte einen Zustand");
      for (const instanz of [a, b]) {
        const antwort = await init(instanz, sql, callId);
        assert.equal(antwort.status, HTTP_OK);
        const { eroeffnung, eroeffnung_gesagt: gesagt } = antwort.json.dynamic_variables;
        assert.notEqual(eroeffnung, "", "der Agent hat eine eigene Eröffnung zu sprechen");
        assert.equal(gesagt, eroeffnung);
      }
    });

    await ctx.test("Liefert der Anbieter keine Kennung fuer das Vorspann-Bein, bleibt keine Zeile zurueck", async () => {
      assert.notEqual((await platziere(a, ZIEL_OHNE_KENNUNG)).status, HTTP_OK);
      assert.equal(await zustandszeilen(sql, await callIdVon(sql, ZIEL_OHNE_KENNUNG)), 0);
    });

    await ctx.test("Wird der Anruf waehrend der Wahl abgebrochen, bleibt keine Zeile zurueck", async () => {
      const start = platziere(a, ZIEL_ABBRUCH);
      const callId = await wahlBegonnen.promise;
      const abbruch = await abrufMitFrist(`${a.localUrl}/api/calls/${callId}/cancel`, { method: "POST" });
      assert.equal(abbruch.status, HTTP_OK);
      wahlFrei.resolve();
      await start;
      assert.equal(await callIdVon(sql, ZIEL_ABBRUCH), callId);
      assert.equal(await zustandszeilen(sql, callId), 0);
    });
  });
});
