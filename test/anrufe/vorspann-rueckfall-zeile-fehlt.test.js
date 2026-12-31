import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makeTelnyxSigner, nowSeconds } from "../helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { mitZweiHermesAufPostgres, postgresVorhanden } from "./hermes-mit-postgres.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const AUDIO = Buffer.alloc(200_000, 0xab);
const STATUS_SQL = "SELECT status, failure_reason FROM call WHERE id = $1";
const PLAETZE_FRUEHERER_ANRUFE_FREI_SQL = "DELETE FROM leitungsplatz";
const ZUSTAND_LOESCHEN_SQL = "DELETE FROM vorspann_zustand WHERE call_id = $1";
const SEIT_EINER_MINUTE_ABGEHOBEN_SQL = `UPDATE call SET answered_at = to_char((started_at::timestamptz - interval '1 minute') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') WHERE id = $1`;
const BUCHUNGEN_SQL = "SELECT id, quantity::int AS minuten FROM usage_event WHERE call_id = $1 AND kind = 'voice_minute'";
const neuanlageSperrenSql = (callId) => `CREATE FUNCTION anrufzeile_bleibt_weg() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
  CREATE TRIGGER anrufzeile_bleibt_weg BEFORE INSERT ON call FOR EACH ROW WHEN (NEW.id = '${callId}') EXECUTE FUNCTION anrufzeile_bleibt_weg()`;

const LAEUFT = { status: "active", failure_reason: null };

const beinDes = (callId) => `cc_callee_${callId}`;

async function leseRumpf(anfrage) {
  const teile = [];
  for await (const teil of anfrage) teile.push(teil);
  return Buffer.concat(teile).toString();
}

async function starteAnbieter(t) {
  const aufrufe = [];
  const attrappe = await starteAttrappe(async (anfrage, antwort) => {
    const roh = await leseRumpf(anfrage);
    if (anfrage.url.startsWith("/v1/text-to-speech/")) {
      antwort.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
      return antwort.end(AUDIO);
    }
    aufrufe.push(anfrage.url);
    const callId = anfrage.url === "/v2/calls" ? JSON.parse(roh).command_id.replace(/^vorspann-/, "") : "";
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    return antwort.end(JSON.stringify({ data: { sid: "v3:andere", result: "ok", call_control_id: beinDes(callId) } }));
  });
  t.after(() => attrappe.close());
  const befehle = (callId, befehl) => aufrufe.filter((url) => url.includes(beinDes(callId)) && url.endsWith(`/actions/${befehl}`)).length;
  return {
    url: attrappe.url,
    aufgelegt: (callId) => befehle(callId, "hangup"),
    abgespielt: (callId) => befehle(callId, "playback_start"),
  };
}

function macheLauf({ a, b, sql, signer, anbieter }) {
  let nr = 0;
  return {
    a,
    b,
    sql,
    anbieter,
    async anrufOhneZustand() {
      await sql(PLAETZE_FRUEHERER_ANRUFE_FREI_SQL);
      nr += 1;
      const antwort = await abrufMitFrist(`${a.localUrl}/api/calls`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: `+491511239900${nr}`, objective: "Termin am Donnerstag vereinbaren", opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren." }),
      });
      const rumpf = await antwort.json();
      assert.equal(antwort.status, HTTP_OK, JSON.stringify(rumpf));
      await sql(ZUSTAND_LOESCHEN_SQL, [rumpf.callId]);
      return rumpf.callId;
    },
    async melde(srv, callId, { art, payload = { call_control_id: beinDes(callId) } }) {
      const rumpf = JSON.stringify({ data: { id: `evt-${art}-${callId}-${payload.call_control_id}`, event_type: art, payload } });
      const zeitstempel = String(nowSeconds());
      const antwort = await abrufMitFrist(`${srv.localUrl}/voice/vorspann?callId=${callId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "telnyx-signature-ed25519": signer.sign(zeitstempel, rumpf), "telnyx-timestamp": zeitstempel },
        body: rumpf,
      });
      await srv.hintergrund.abwarten();
      return antwort.status;
    },
    stand: async (callId) => (await sql(STATUS_SQL, [callId])).rows[0],
  };
}

test("Anruf ohne gespeicherten Zustand des Vorspanns", { timeout: ZEITGRENZE_MS }, async (ctx) => {
  if (!postgresVorhanden()) return;
  const signer = makeTelnyxSigner();
  const anbieter = await starteAnbieter(ctx);
  const env = {
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    ELEVENLABS_API_BASE: anbieter.url,
    TELNYX_API_BASE: anbieter.url,
  };
  await mitZweiHermesAufPostgres(ctx, { env }, async (instanzen) => {
    const { a, b, sql, anrufOhneZustand, melde, stand } = macheLauf({ ...instanzen, signer, anbieter });

    await ctx.test("Fehlt die Zeile in der Datenbank, endet der Anruf auf Instanz B mit zustand_fehlt und das Bein ist aufgelegt", async () => {
      const callId = await anrufOhneZustand();

      assert.equal(await melde(b, callId, { art: "call.answered" }), HTTP_OK);

      assert.deepEqual(await stand(callId), { status: "failed", failure_reason: "zustand_fehlt" });
      assert.equal(anbieter.aufgelegt(callId), 1, "Auflegebefehle für das Bein");
      assert.equal(anbieter.abgespielt(callId), 0, "Ansagen auf dem Bein");
    });

    await ctx.test("Ohne Zustandszeile beendet ein unbekanntes, kennungsloses oder fremdes Ereignis oder die Meldung angelegt den Anruf nicht", async () => {
      const callId = await anrufOhneZustand();

      assert.equal(await melde(b, callId, { art: "call.bridged" }), HTTP_OK);
      assert.deepEqual(await stand(callId), LAEUFT, "nach einem unbekannten Ereignis");
      assert.equal(await melde(b, callId, { art: "call.initiated" }), HTTP_OK);
      assert.deepEqual(await stand(callId), LAEUFT, "nach der Meldung angelegt");
      assert.equal(await melde(b, callId, { art: "call.answered", payload: { call_control_id: "cc_fremd" } }), HTTP_OK);
      assert.deepEqual(await stand(callId), LAEUFT, "nach dem Abheben einer fremden Leitung");
      await sql("UPDATE call SET call_control_id = NULL, el_call_control_id = NULL WHERE id = $1", [callId]);
      assert.equal(await melde(b, callId, { art: "call.answered", payload: {} }), HTTP_OK);
      assert.deepEqual(await stand(callId), LAEUFT, "nach einem Ereignis ohne Kennung");
      assert.equal(anbieter.aufgelegt(callId), 0, "Auflegebefehle für das Bein");
    });

    await ctx.test("Fuehrt die Datenbank einen hier beendeten Anruf wieder als laufend, beendet ihn das naechste Auflegen, und es bleibt bei der einen Buchung", async () => {
      const callId = await anrufOhneZustand();
      await sql(SEIT_EINER_MINUTE_ABGEHOBEN_SQL, [callId]);
      const abbruch = await abrufMitFrist(`${a.localUrl}/api/calls/${callId}/cancel`, { method: "POST" });
      assert.equal(abbruch.status, HTTP_OK);
      await a.hintergrund.abwarten();
      const { rows: gebucht } = await sql(BUCHUNGEN_SQL, [callId]);
      assert.equal(gebucht.length, 1, "Vorbedingung: der Abbruch hat die Minuten einmal gebucht");
      await sql("UPDATE call SET status = 'active', ended_at = NULL WHERE id = $1", [callId]);

      assert.equal(await melde(a, callId, { art: "call.hangup" }), HTTP_OK);

      assert.equal((await stand(callId)).status, "failed", "das Auflegen beendet den wieder laufenden Anruf");
      assert.deepEqual((await sql(BUCHUNGEN_SQL, [callId])).rows, gebucht, "das zweite Ende bucht den Anruf kein zweites Mal");
    });

    await ctx.test("Fehlt die Anrufzeile in der Datenbank, antwortet eine andere Instanz auf das Auflegen mit 200 und legt keine Leitung auf", async () => {
      const callId = await anrufOhneZustand();
      await sql(neuanlageSperrenSql(callId));
      await sql("DELETE FROM call WHERE id = $1", [callId]);

      assert.equal(await melde(b, callId, { art: "call.hangup" }), HTTP_OK);

      assert.equal(anbieter.aufgelegt(callId), 0, "Auflegebefehle für das Bein");
      assert.equal(anbieter.abgespielt(callId), 0, "Ansagen auf dem Bein");
    });
  });
});
