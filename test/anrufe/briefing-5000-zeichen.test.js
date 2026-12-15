import assert from "node:assert/strict";
import { test } from "node:test";

import { OWNER_TEST_FIRST_NAME, OWNER_TEST_LAST_NAME, mcpPost, readRpcMessage, seedState, toolCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { initInhaltAufPglite } from "./init-inhalt-pglite.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const BRIEFING_HOECHSTLAENGE = 5000;
const ZIEL = "+491713920012";
const AUFTRAG = "Ich möchte einen Termin für einen Herrenhaarschnitt vereinbaren.";
const SATZ = "Ich rufe an, um einen Termin für einen Herrenhaarschnitt zu vereinbaren.";
const KOERPER_ZU_LANG = { error: "too_long", field: "briefing", max: BRIEFING_HOECHSTLAENGE };

const briefingMitLaenge = (laenge) => `${"Max mag kurze Haare und kommt gern samstags. ".repeat(laenge).slice(0, laenge - 1)}.`;
const BRIEFING_HOECHSTLAENGE_TEXT = briefingMitLaenge(BRIEFING_HOECHSTLAENGE);
const BRIEFING_ZU_LANG = briefingMitLaenge(BRIEFING_HOECHSTLAENGE + 1);

function starteHermes() {
  return starteHermesAufPglite({
    env: {
      ELEVENLABS_OUTBOUND_ENABLED: "true",
      ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
      ELEVENLABS_OUTBOUND_VORSPANN: "true",
      ELEVENLABS_RESULT_POLL_MS: "60000",
      OWNER_SELF_CALL_ENABLED: "true",
      OWNER_SELF_CALL_TENANT_IDS: BOOTSTRAP_TENANT_ID,
    },
    seed: seedState({
      tenants: [
        {
          id: BOOTSTRAP_TENANT_ID,
          status: "active",
          ownerName: `${OWNER_TEST_FIRST_NAME} ${OWNER_TEST_LAST_NAME}`,
          firstName: OWNER_TEST_FIRST_NAME,
          privateNumber: ZIEL,
        },
      ],
      profiles: { [BOOTSTRAP_TENANT_ID]: { maxCallsPerHour: null } },
    }),
  });
}

async function mitHermes(lauf) {
  const srv = await starteHermes();
  try {
    return await lauf(srv);
  } finally {
    await srv.stop();
  }
}

const anrufKoerper = (briefing) => ({ to: ZIEL, objective: AUFTRAG, language: "de", opening_sentence: SATZ, briefing });

async function perHttp(srv, briefing) {
  const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(anrufKoerper(briefing)),
  });
  const text = await res.text();
  return { status: res.status, text, callId: res.status === HTTP_OK ? JSON.parse(text).callId : undefined };
}

async function perMcp(srv, briefing) {
  const rpc = await readRpcMessage(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("place_call", anrufKoerper(briefing))));
  const inhalt = rpc.result?.content ?? [];
  const text = rpc.error ? rpc.error.message : inhalt.map((teil) => teil.text).join("\n");
  const abgelehnt = Boolean(rpc.error) || rpc.result?.isError === true;
  return { abgelehnt, text, callId: rpc.result?.structuredContent?.call_id };
}

async function hintergrundImAnrufstart(srv, callId) {
  const start = await initInhaltAufPglite(srv, { callId });
  return start.dynamic_variables.background;
}

const ausgehendeAnrufe = async (srv) => (await srv.leseSpeicher()).calls.filter((anruf) => anruf.direction === "outbound");

test("Briefing mit genau 5000 Zeichen per POST /api/calls: der Anruf entsteht und der Hintergrund trägt das ganze Briefing", async () => {
  assert.equal(BRIEFING_HOECHSTLAENGE_TEXT.length, BRIEFING_HOECHSTLAENGE);
  await mitHermes(async (srv) => {
    const antwort = await perHttp(srv, BRIEFING_HOECHSTLAENGE_TEXT);
    assert.equal(antwort.status, HTTP_OK, `ein Briefing mit 5000 Zeichen wird angenommen: ${antwort.text}`);
    const hintergrund = await hintergrundImAnrufstart(srv, antwort.callId);
    assert.ok(
      hintergrund.includes(BRIEFING_HOECHSTLAENGE_TEXT),
      "die Variable background des Anrufstarts enthält das Briefing mit 5000 Zeichen vollständig",
    );
  });
});

test("Briefing mit genau 5000 Zeichen per place_call (MCP): der Anruf entsteht und der Hintergrund trägt das ganze Briefing", async () => {
  await mitHermes(async (srv) => {
    const antwort = await perMcp(srv, BRIEFING_HOECHSTLAENGE_TEXT);
    assert.equal(antwort.abgelehnt, false, `place_call nimmt ein Briefing mit 5000 Zeichen an: ${antwort.text}`);
    assert.ok(antwort.callId, `place_call liefert eine call_id: ${antwort.text}`);
    const hintergrund = await hintergrundImAnrufstart(srv, antwort.callId);
    assert.ok(
      hintergrund.includes(BRIEFING_HOECHSTLAENGE_TEXT),
      "die Variable background des Anrufstarts enthält das Briefing mit 5000 Zeichen vollständig",
    );
  });
});

test("Briefing mit 5001 Zeichen: HTTP 400 und MCP-Eingabefehler mit der Meldung zur Höchstlänge, kein Anruf", async () => {
  assert.equal(BRIEFING_ZU_LANG.length, BRIEFING_HOECHSTLAENGE + 1);
  await mitHermes(async (srv) => {
    const perRoute = await perHttp(srv, BRIEFING_ZU_LANG);
    assert.equal(perRoute.status, HTTP_BAD_REQUEST, `POST /api/calls lehnt 5001 Zeichen ab: ${perRoute.text}`);
    assert.deepEqual(JSON.parse(perRoute.text), KOERPER_ZU_LANG, "die Antwort nennt Kennung, Feld und Höchstlänge 5000");
    const perWerkzeug = await perMcp(srv, BRIEFING_ZU_LANG);
    assert.equal(perWerkzeug.abgelehnt, true, `place_call lehnt 5001 Zeichen ab: ${perWerkzeug.text}`);
    assert.match(perWerkzeug.text, /briefing is too long \(max\. 5000 characters\)/, "der Eingabefehler nennt die Höchstlänge 5000 auf Englisch");
    assert.deepEqual(await ausgehendeAnrufe(srv), [], "ein zu langes Briefing legt keinen Anruf an");
  });
});
