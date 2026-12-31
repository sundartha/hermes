import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const GRENZE = Object.freeze({ timeout: 120_000 });

const CONSULT_PATH = "/webhooks/elevenlabs/consult";
const TOOL_TOKEN_HEADER = "x-hermes-tool-token";
const TOOL_TOKEN = "el-tool-token-testgeheim";
const QUESTION = "Darf ich den Termin am Donnerstag zusagen?";
const FOREIGN_TENANT_ID = "tenant_fremd";

const ZUSTELLFRIST_MS = 20_000;
const GEMEINSAME_ABFRAGE = /\bxmin\b/;
const RUNDEN_NACH_DEM_VORSTELLEN = 3;

const CONSULT_ENV = Object.freeze({
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
  EL_CONSULT_DELIVERY_MS: String(ZUSTELLFRIST_MS),
});

const ANRUF_FALSCHER_TOKEN = "call_falscher_token";
const ANRUF_OHNE_TOKEN_IN_DER_UMGEBUNG = "call_ohne_token_umgebung";
const ANRUF_NEBENAN = "call_nebenan";
const ANRUF_FREMD = "call_fremd";
const ANRUF_BEENDET = "call_beendet";
const ANRUF_PROTOKOLL = "call_protokoll";
const ANRUF_AUFTRAGGEBER = "call_auftraggeber";
const ANRUF_DRITTER = "call_dritter";
const ANRUF_KENNUNG = "call_kennung";
const ANRUF_FRAGE = "call_frage";
const gespraechVon = (callId) => `conv_${callId}`;

const laufenderAnruf = (id, overrides = {}) =>
  seedCall({ id, status: "active", maxDurationS: 3600, elevenlabsConversationId: gespraechVon(id), ...overrides });

let srv;
before(async () => {
  srv = await starteHermesAufTestdatenbank({
    env: { ...CONSULT_ENV, ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN, SKIP_TWILIO_SIGNATURE_CHECK: "false" },
    seed: seedState({
      tenants: [{ id: FOREIGN_TENANT_ID, status: "active", ownerName: "Fremd", kycLevel: "card" }],
      calls: [
        laufenderAnruf(ANRUF_FALSCHER_TOKEN),
        laufenderAnruf(ANRUF_NEBENAN),
        laufenderAnruf(ANRUF_FREMD, { tenantId: FOREIGN_TENANT_ID }),
        laufenderAnruf(ANRUF_BEENDET, { status: "completed", endedAt: new Date().toISOString() }),
        laufenderAnruf(ANRUF_PROTOKOLL),
        laufenderAnruf(ANRUF_AUFTRAGGEBER, { calleeIsOwner: true }),
        laufenderAnruf(ANRUF_DRITTER),
        laufenderAnruf(ANRUF_KENNUNG),
        laufenderAnruf(ANRUF_FRAGE),
      ],
    }),
  });
  await uhrAnhalten(srv);
});
after(() => srv?.stop());

const post = (hermes, body, headers = {}) =>
  abrufMitFrist(`${hermes.localUrl}${CONSULT_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

const withToken = (body) => post(srv, body, { [TOOL_TOKEN_HEADER]: TOOL_TOKEN });

async function rueckfragenVon(callId, hermes = srv) {
  const { calls } = await hermes.leseSpeicher();
  return calls.find((call) => call.id === callId).consults ?? [];
}

const rueckfrageGestellt = (t, callId) => srv.warteBis(t, async () => (await rueckfragenVon(callId)).length === 1);

async function protokollIstDa(t) {
  const bisher = srv.stdout.length;
  const res = await abrufMitFrist(`${srv.localUrl}/voice/status`, { method: "POST" });
  assert.equal(res.status, HTTP_FORBIDDEN, "/voice/status ohne Signatur schreibt die Zeile, auf die hier gewartet wird");
  await srv.warteBis(t, () => /\[voice-signature\][^\n]*provider=unknown/.test(srv.stdout.slice(bisher)));
}

test("EL-CONSULT S1: Ohne den richtigen Tool-Token bekommt der Aufrufer 403, es entsteht keine Rückfrage, und die Frage steht nicht im Protokoll", GRENZE, async (t) => {
  const geheimeFrage = "Darf ich dem Unbekannten den Schlüssel geben?";
  const body = { conversation_id: gespraechVon(ANRUF_FALSCHER_TOKEN), question: geheimeFrage };
  for (const [angriff, kopf] of [
    ["kein Header", {}],
    ["leerer Header", { [TOOL_TOKEN_HEADER]: "" }],
    ["falscher Token", { [TOOL_TOKEN_HEADER]: "voellig-anderer-token" }],
    ["Token als Präfix", { [TOOL_TOKEN_HEADER]: "el-tool-token-testgehei" }],
    ["Token mit Anhang", { [TOOL_TOKEN_HEADER]: "el-tool-token-testgeheimx" }],
    ["Token in Großbuchstaben", { [TOOL_TOKEN_HEADER]: "EL-TOOL-TOKEN-TESTGEHEIM" }],
  ])
    assert.equal((await post(srv, body, kopf)).status, HTTP_FORBIDDEN, angriff);
  assert.deepEqual(await rueckfragenVon(ANRUF_FALSCHER_TOKEN), []);

  await protokollIstDa(t);
  assert.ok(!srv.stdout.includes(geheimeFrage), `Rückfrage im Protokoll:\n${srv.stdout}`);
});

test("Ist kein Tool-Token eingestellt, weist Hermes jede Rückfrage mit 403 ab", GRENZE, async () => {
  const ohneToken = await starteHermesAufTestdatenbank({
    env: { ...CONSULT_ENV, ELEVENLABS_TOOL_TOKEN: "" },
    seed: seedState({ calls: [laufenderAnruf(ANRUF_OHNE_TOKEN_IN_DER_UMGEBUNG)] }),
  });
  try {
    const body = { conversation_id: gespraechVon(ANRUF_OHNE_TOKEN_IN_DER_UMGEBUNG), question: QUESTION };
    for (const [angriff, kopf] of [
      ["mit irgendeinem Token", { [TOOL_TOKEN_HEADER]: TOOL_TOKEN }],
      ["mit leerem Token", { [TOOL_TOKEN_HEADER]: "" }],
      ["ohne Token", {}],
    ])
      assert.equal((await post(ohneToken, body, kopf)).status, HTTP_FORBIDDEN, angriff);
    assert.deepEqual(await rueckfragenVon(ANRUF_OHNE_TOKEN_IN_DER_UMGEBUNG, ohneToken), []);
  } finally {
    await ohneToken.stop();
  }
});

test("EL-CONSULT S2: Eine erfundene, fehlende oder beendete Gesprächskennung bekommt 404, und kein anderer Anruf bekommt die Rückfrage", GRENZE, async () => {
  for (const [kennung, body] of [
    ["frei erfunden", { conversation_id: "conv_el_frei_erfunden", question: QUESTION }],
    ["fehlt", { question: QUESTION }],
    ["Anruf schon beendet", { conversation_id: gespraechVon(ANRUF_BEENDET), question: QUESTION }],
  ])
    assert.equal((await withToken(body)).status, HTTP_NOT_FOUND, kennung);
  assert.deepEqual(await rueckfragenVon(ANRUF_BEENDET), [], "beendeter Anruf");
  assert.deepEqual(await rueckfragenVon(ANRUF_NEBENAN), [], "laufender Anruf desselben Kunden");
  assert.deepEqual(await rueckfragenVon(ANRUF_FREMD), [], "laufender Anruf eines anderen Kunden");
});

test("EL-CONSULT S4: Rufnummer und Gesprächsinhalt einer Rückfrage stehen in keiner Protokollzeile", GRENZE, async (t) => {
  const nummer = "+4915199887766";
  const inhalt = "Frau Sommer sagt, die Rechnung 4711 sei seit Mai offen";
  const body = {
    conversation_id: gespraechVon(ANRUF_PROTOKOLL),
    question: `Soll ich ${nummer} zurueckrufen? ${inhalt}`,
    caller_number: nummer,
  };
  const angenommen = withToken(body);
  await rueckfrageGestellt(t, ANRUF_PROTOKOLL);
  await uhrVorstellen(srv, ZUSTELLFRIST_MS);
  assert.equal((await angenommen).status, HTTP_OK, "Hermes hat die Rückfrage verarbeitet");
  assert.equal((await post(srv, body)).status, HTTP_FORBIDDEN, "ohne Token abgewiesen");

  await protokollIstDa(t);
  assert.ok(!srv.stdout.includes(nummer), `Rufnummer im Protokoll:\n${srv.stdout}`);
  assert.ok(!srv.stdout.includes(inhalt), `Gesprächsinhalt im Protokoll:\n${srv.stdout}`);
});

for (const [angerufener, callId] of [
  ["der Auftraggeber selbst", ANRUF_AUFTRAGGEBER],
  ["ein Dritter", ANRUF_DRITTER],
])
  test(`EL-CONSULT S5: Holt niemand die Rückfrage ab, bekommt der Agent erst nach der Zustellfrist timeout mit not_delivered; am Telefon ist ${angerufener}`, GRENZE, async (t) => {
    let beantwortet = false;
    const abruf = withToken({ conversation_id: gespraechVon(callId), question: QUESTION }).finally(() => {
      beantwortet = true;
    });
    await rueckfrageGestellt(t, callId);

    await uhrVorstellen(srv, ZUSTELLFRIST_MS - 1);
    const runden = await srv.anfragen.zaehlen(GEMEINSAME_ABFRAGE, callId);
    await srv.warteBis(t, async () => beantwortet || (await srv.anfragen.gezaehlt(runden)) >= RUNDEN_NACH_DEM_VORSTELLEN);
    assert.equal(beantwortet, false, "1 ms vor der Zustellfrist wartet der Agent noch auf die Antwort");

    await uhrVorstellen(srv, 1);
    const antwort = await abruf;
    assert.equal(antwort.status, HTTP_OK);
    const { status, reason } = await antwort.json();
    assert.deepEqual({ status, reason }, { status: "timeout", reason: "not_delivered" });
    assert.deepEqual(
      (await rueckfragenVon(callId)).map((rueckfrage) => [rueckfrage.questions, rueckfrage.status, rueckfrage.timeoutReason]),
      [[[QUESTION], "timed_out", "not_delivered"]],
      "die Rückfrage steht einmal und mit ihrem Grund am Anruf",
    );
  });

test("EL-CONSULT 3479-5a: Eine Gesprächskennung, die kein Text auf oberster Ebene ist, bekommt 404, und es entsteht keine Rückfrage", GRENZE, async () => {
  const kennung = gespraechVon(ANRUF_KENNUNG);
  for (const [name, body] of [
    ["conversation_id Zahl", { conversation_id: 42, question: QUESTION }],
    ["conversation_id Liste", { conversation_id: [kennung], question: QUESTION }],
    ["conversation_id null", { conversation_id: null, question: QUESTION }],
    ["conversation_id leer", { conversation_id: "", question: QUESTION }],
    ["Körper als Liste", [{ conversation_id: kennung, question: QUESTION }]],
  ]) {
    const res = await withToken(body);
    assert.equal(res.status, HTTP_NOT_FOUND, name);
    assert.deepEqual(await res.json(), { error: "kein_laufender_anruf" }, name);
  }
  assert.deepEqual(await rueckfragenVon(ANRUF_KENNUNG), []);
});

test("EL-CONSULT 3479-5b: Ohne eine Frage als Text auf oberster Ebene bekommt der Agent 400 keine_frage, und es entsteht keine Rückfrage", GRENZE, async () => {
  for (const [name, nutzlast] of [
    ["question Zahl", { question: 42 }],
    ["question Liste", { question: [QUESTION] }],
    ["question Objekt", { question: { text: QUESTION } }],
    ["question true", { question: true }],
    ["question null", { question: null }],
    ["question leer", { question: "" }],
    ["question Leerraum", { question: "   \n\t " }],
    ["question fehlt", {}],
    ["question im parameters-Umschlag", { tool_name: "get_consult", parameters: { question: QUESTION } }],
  ]) {
    const res = await withToken({ conversation_id: gespraechVon(ANRUF_FRAGE), ...nutzlast });
    assert.equal(res.status, HTTP_BAD_REQUEST, name);
    assert.deepEqual(await res.json(), { error: "keine_frage" }, name);
  }
  assert.deepEqual(await rueckfragenVon(ANRUF_FRAGE), []);
});
