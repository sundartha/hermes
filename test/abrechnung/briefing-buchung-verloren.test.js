import assert from "node:assert/strict";
import { after, test } from "node:test";

import { makeJsonMessage, toolUse } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { EL_OUTBOUND_BOOT_ENV, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const MODELL = "claude-sonnet-5";
const ZIEL = "+4915112348827";
const BRIEFING_TEXT = "Tischreservierung fuer zwei Personen.";
const EIGENE_NOTIZ = "zu zweit, am Fenster";
const EINGABE_TOKEN = 1000;
const AUSGABE_TOKEN = 500;
const SCHREIBEN_IN_VERBRAUCH = /^\s*INSERT\s+INTO\s+usage\b/i;
const BUCHUNG_VERLOREN = "[nutzung] buchung verloren";
const NICHT_BEHANDELT = "unhandledRejection";

function behandle({ res }) {
  const nachricht = {
    ...makeJsonMessage("msg_briefing_verloren")([toolUse("hintergrund", { summary: BRIEFING_TEXT })]),
    model: MODELL,
    usage: { input_tokens: EINGABE_TOKEN, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: AUSGABE_TOKEN },
  };
  res.writeHead(HTTP_OK, { "content-type": "application/json" });
  res.end(JSON.stringify(nachricht));
}

const modell = await starteAnbieterServer(behandle);
after(() => modell.close());

const UMGEBUNG = {
  ANTHROPIC_BASE_URL: modell.url,
  ANTHROPIC_API_KEY: "test-briefing-verloren-key",
  LLM_MODEL: MODELL,
  LLM_BREAKER_THRESHOLD: "1000",
  ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
  ALLOWED_COUNTRY_CODES: "*",
  ...EL_OUTBOUND_BOOT_ENV,
  ELEVENLABS_OPENING_LINE_LLM_ENABLED: "false",
  PRECALL_BRIEFING_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  PAYMENT_ENABLED: "false",
  SKIP_TWILIO_SIGNATURE_CHECK: "false",
};

const NUTZUNG_SQL = "SELECT input_tokens::int AS eingabe FROM usage WHERE tenant_id = $1";

async function mitHermes(lauf) {
  const seed = seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel" }] });
  const srv = await starteHermesAufTestdatenbank({ seed, env: UMGEBUNG });
  try {
    return await lauf(srv);
  } finally {
    await srv.stop();
  }
}

const anrufMitBriefing = (srv) =>
  abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      to: ZIEL,
      objective: "Tisch reservieren",
      opening_sentence: "Es geht um Folgendes: Tisch reservieren.",
      briefing: EIGENE_NOTIZ,
    }),
  });

async function logBarrier(t, srv) {
  const res = await abrufMitFrist(`${srv.localUrl}/voice/status`, { method: "POST" });
  assert.equal(res.status, HTTP_FORBIDDEN, "Log-Schranke: /voice/status ohne Signatur = 403");
  await srv.warteBis(t, () => /\[voice-signature\][^\n]*provider=unknown/.test(srv.stdout));
}

const verlustZeilen = (srv) => srv.stdout.split("\n").filter((zeile) => zeile.includes(BUCHUNG_VERLOREN));

test("Scheitert die Buchung der Kurzvorbereitung, kommt das Briefing trotzdem an den Anruf, der Anruf wird angelegt, und der Verlust steht mit Mandant im Protokoll", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(async (srv) => {
    await srv.stoeren.mitFehler(SCHREIBEN_IN_VERBRAUCH);

    const antwort = await anrufMitBriefing(srv);

    assert.equal(antwort.status, HTTP_OK, "der Anruf wird angelegt");
    const koerper = await antwort.json();
    assert.equal(koerper.context_received.summary, true, "das Briefing kam an");
    await srv.stoeren.aufheben();
    const call = (await srv.leseSpeicher()).calls.find((anruf) => anruf.id === koerper.callId);
    assert.equal(call?.context?.summary, BRIEFING_TEXT, "das Briefing steht am Anruf");

    await logBarrier(t, srv);
    const zeilen = verlustZeilen(srv).filter((zeile) => zeile.includes("kante=trackUsage"));
    assert.equal(zeilen.length, 1, `genau eine Verlustzeile fuer die Briefing-Token, Ausgabe:\n${verlustZeilen(srv).join("\n")}`);
    assert.ok(zeilen[0].includes(`mandant=${BOOTSTRAP_TENANT_ID}`), zeilen[0]);
    assert.ok(!srv.stdout.includes(EIGENE_NOTIZ) && !srv.stdout.includes(BRIEFING_TEXT), "kein Gespraechsinhalt im Protokoll");
    assert.ok(!srv.stdout.includes(NICHT_BEHANDELT), `keine unbehandelte Ablehnung:\n${srv.stdout}`);
  });
});

test("Gelingt die Buchung der Kurzvorbereitung, stehen die Briefing-Token genau einmal im Verbrauch und nichts meldet einen Verlust", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(async (srv) => {
    const antwort = await anrufMitBriefing(srv);
    assert.equal(antwort.status, HTTP_OK);
    await antwort.arrayBuffer();

    const { rows } = await srv.sql(NUTZUNG_SQL, [BOOTSTRAP_TENANT_ID]);
    assert.deepEqual(rows.map((zeile) => zeile.eingabe), [EINGABE_TOKEN], "die Briefing-Token sind genau einmal gebucht");
    await logBarrier(t, srv);
    assert.deepEqual(verlustZeilen(srv), []);
  });
});
