import assert from "node:assert/strict";
import { before, test } from "node:test";

import { OWNER_TEST_FIRST_NAME, OWNER_TEST_LAST_NAME, mcpPost, readRpcMessage, seedState, toolCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { initInhaltAufTestdatenbank } from "./init-inhalt-testdatenbank.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const BRIEFING_HOECHSTLAENGE = 5000;
const ZEITGRENZE = { timeout: 120_000 };
const PRIVATE_NUMMER = "+491713920012";
const ZIEL_HTTP = "+491713920013";
const ZIEL_MCP = "+491713920014";
const ZIEL_ZU_LANG = "+491713920015";
const AUFTRAG = "Ich möchte einen Termin für einen Herrenhaarschnitt vereinbaren.";
const SATZ = "Ich rufe an, um einen Termin für einen Herrenhaarschnitt zu vereinbaren.";
const KOERPER_ZU_LANG = { error: "too_long", field: "briefing", max: BRIEFING_HOECHSTLAENGE };

const briefingMitLaenge = (laenge) => `${"Max mag kurze Haare und kommt gern samstags. ".repeat(laenge).slice(0, laenge - 1)}.`;
const BRIEFING_HOECHSTLAENGE_TEXT = briefingMitLaenge(BRIEFING_HOECHSTLAENGE);
const BRIEFING_ZU_LANG = briefingMitLaenge(BRIEFING_HOECHSTLAENGE + 1);

function starteHermes() {
  return starteHermesAufTestdatenbank({
    env: {
      ELEVENLABS_OUTBOUND_ENABLED: "true",
      ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
      ELEVENLABS_OUTBOUND_VORSPANN: "true",
      ELEVENLABS_RESULT_POLL_MS: "60000",
    },
    seed: seedState({
      tenants: [
        {
          id: BOOTSTRAP_TENANT_ID,
          status: "active",
          ownerName: `${OWNER_TEST_FIRST_NAME} ${OWNER_TEST_LAST_NAME}`,
          firstName: OWNER_TEST_FIRST_NAME,
          privateNumber: PRIVATE_NUMMER,
        },
      ],
      profiles: { [BOOTSTRAP_TENANT_ID]: { maxCallsPerHour: null } },
    }),
  });
}

let srv;

before(async (t) => {
  srv = await starteHermes();
  t.after(() => srv.stop());
}, ZEITGRENZE);

const anrufKoerper = (to, briefing) => ({ to, objective: AUFTRAG, language: "de", opening_sentence: SATZ, briefing });

async function perHttp(to, briefing) {
  const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(anrufKoerper(to, briefing)),
  });
  const text = await res.text();
  return { status: res.status, text, callId: res.status === HTTP_OK ? JSON.parse(text).callId : undefined };
}

async function perMcp(to, briefing) {
  const rpc = await readRpcMessage(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("place_call", anrufKoerper(to, briefing))));
  const inhalt = rpc.result?.content ?? [];
  const text = rpc.error ? rpc.error.message : inhalt.map((teil) => teil.text).join("\n");
  const abgelehnt = Boolean(rpc.error) || rpc.result?.isError === true;
  return { abgelehnt, text, callId: rpc.result?.structuredContent?.call_id };
}

async function hintergrundImAnrufstart(srv, callId) {
  const start = await initInhaltAufTestdatenbank(srv, { callId });
  return start.dynamic_variables.background;
}

const anrufeAn = async (to) => (await srv.leseSpeicher()).calls.filter((anruf) => anruf.to === to);

test("Briefing mit genau 5000 Zeichen per POST /api/calls: der Anruf entsteht und der Hintergrund trägt das ganze Briefing", ZEITGRENZE, async () => {
  assert.equal(BRIEFING_HOECHSTLAENGE_TEXT.length, BRIEFING_HOECHSTLAENGE);
  const antwort = await perHttp(ZIEL_HTTP, BRIEFING_HOECHSTLAENGE_TEXT);
  assert.equal(antwort.status, HTTP_OK, `ein Briefing mit 5000 Zeichen wird angenommen: ${antwort.text}`);
  const hintergrund = await hintergrundImAnrufstart(srv, antwort.callId);
  assert.ok(
    hintergrund.includes(BRIEFING_HOECHSTLAENGE_TEXT),
    "die Variable background des Anrufstarts enthält das Briefing mit 5000 Zeichen vollständig",
  );
});

test("Briefing mit genau 5000 Zeichen per place_call (MCP): der Anruf entsteht und der Hintergrund trägt das ganze Briefing", ZEITGRENZE, async () => {
  const antwort = await perMcp(ZIEL_MCP, BRIEFING_HOECHSTLAENGE_TEXT);
  assert.equal(antwort.abgelehnt, false, `place_call nimmt ein Briefing mit 5000 Zeichen an: ${antwort.text}`);
  assert.ok(antwort.callId, `place_call liefert eine call_id: ${antwort.text}`);
  const hintergrund = await hintergrundImAnrufstart(srv, antwort.callId);
  assert.ok(
    hintergrund.includes(BRIEFING_HOECHSTLAENGE_TEXT),
    "die Variable background des Anrufstarts enthält das Briefing mit 5000 Zeichen vollständig",
  );
});

test("Briefing mit 5001 Zeichen: HTTP 400 und MCP-Eingabefehler mit der Meldung zur Höchstlänge, kein Anruf", ZEITGRENZE, async () => {
  assert.equal(BRIEFING_ZU_LANG.length, BRIEFING_HOECHSTLAENGE + 1);
  const perRoute = await perHttp(ZIEL_ZU_LANG, BRIEFING_ZU_LANG);
  assert.equal(perRoute.status, HTTP_BAD_REQUEST, `POST /api/calls lehnt 5001 Zeichen ab: ${perRoute.text}`);
  assert.deepEqual(JSON.parse(perRoute.text), KOERPER_ZU_LANG, "die Antwort nennt Kennung, Feld und Höchstlänge 5000");
  const perWerkzeug = await perMcp(ZIEL_ZU_LANG, BRIEFING_ZU_LANG);
  assert.equal(perWerkzeug.abgelehnt, true, `place_call lehnt 5001 Zeichen ab: ${perWerkzeug.text}`);
  assert.match(perWerkzeug.text, /briefing is too long \(max\. 5000 characters\)/, "der Eingabefehler nennt die Höchstlänge 5000 auf Englisch");
  assert.deepEqual(await anrufeAn(ZIEL_ZU_LANG), [], "ein zu langes Briefing legt keinen Anruf an");
});
