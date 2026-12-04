import assert from "node:assert/strict";
import { test } from "node:test";

import { fristSignal } from "../gemeinsam/antwortfrist.mjs";
import { starteHermesMitPglite, LOGIN_SUB, START_FRIST_MS } from "../abrechnung/server-mit-testdatenbank.js";

const TELNYX = "https://telnyx.kv2.invalid";
const HTTP_OK = 200;
const HTTP_SERVER_ERROR = 500;
const EL_ZIEL = "+4917312346761";
const SPERRE_NAME = "kennung_gesperrt";

process.env.ELEVENLABS_OUTBOUND_ENABLED = "true";
process.env.ELEVENLABS_OUTBOUND_UEBER_TELNYX = "true";
process.env.ELEVENLABS_OUTBOUND_VORSPANN = "true";
process.env.ELEVENLABS_RESULT_POLL_MS = "60000";

const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "", vorspannWahlAbgelehnt: true });

test("6759 K11: lehnt die Datenbank die Kennung ab und scheitert das Auflegen, steht beides im Protokoll und die Antwort meldet den Speicherfehler", async (t) => {
  const meldungen = [];
  t.mock.method(console, "error", (...teile) => meldungen.push(teile.join(" ")));
  await laufendesHermes().anmelden();
  await laufendesHermes().betreiberDarfAnrufen();
  const echt = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, optionen = {}) => {
    const ziel = String(url);
    if (new URL(ziel).origin !== TELNYX) return echt(url, { ...optionen, signal: AbortSignal.any([fristSignal({ wartezeitMs: START_FRIST_MS }), ...(optionen.signal ? [optionen.signal] : [])]) });
    if (ziel.endsWith("/actions/hangup")) return new Response(JSON.stringify({ errors: [{ detail: "auflegen verweigert 6761" }] }), { status: HTTP_SERVER_ERROR });
    return new Response(JSON.stringify({ data: { call_control_id: "cc_6761", result: "ok" } }), { status: HTTP_OK, headers: { "content-type": "application/json" } });
  });
  const { db } = laufendesHermes();
  await db.exec(`CREATE FUNCTION ${SPERRE_NAME}() RETURNS trigger AS $$ BEGIN
    IF to_jsonb(NEW) ->> 'call_control_id' IS DISTINCT FROM to_jsonb(OLD) ->> 'call_control_id' THEN RAISE EXCEPTION 'kennung gesperrt'; END IF;
    RETURN NEW; END $$ LANGUAGE plpgsql;
    CREATE TRIGGER ${SPERRE_NAME} BEFORE UPDATE ON call FOR EACH ROW EXECUTE FUNCTION ${SPERRE_NAME}()`);
  t.after(() => db.exec(`DROP TRIGGER ${SPERRE_NAME} ON call; DROP FUNCTION ${SPERRE_NAME}()`));
  const antwort = await laufendesHermes().aufwaermen("/api/calls", {
    method: "POST",
    headers: { "content-type": "application/json", "x-internal-identity": LOGIN_SUB },
    body: JSON.stringify({ to: EL_ZIEL, objective: "Termin vereinbaren" }),
  });
  assert.equal(antwort.status, HTTP_SERVER_ERROR);
  const zeile = meldungen.find((meldung) => meldung.includes("Auflegen nach abgelehnter Kennung fehlgeschlagen"));
  assert.ok(zeile, meldungen.join("\n"));
  assert.match(zeile, /^\[place_call\] Auflegen nach abgelehnter Kennung fehlgeschlagen call=call_\S+: Telnyx endCallViaCallControl fehlgeschlagen: HTTP 500$/);
});
