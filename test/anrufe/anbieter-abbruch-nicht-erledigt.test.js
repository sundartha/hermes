import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { isoVor } from "../_iel-inbound-harness.js";
import { makeJsonMessage, text } from "../anthropic-sse-fixtures.js";
import { CONVERSATION_FAILED_INVALID_DESTINATION } from "../fixtures/elevenlabs-conversations.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { starteAufzeichnendeAttrappe } from "../helpers/aufzeichnende-attrappe.js";
import { mcpPost, readToolResult, seedCall, seedState, toolCall } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const ZEITGRENZE_MS = 120_000;
const SCHNELLER_ABRUF_MS = "100";
const FRISTEN_TAKT_MS = "40";
const LANGE_HOECHSTDAUER_S = 3600;
const ANGENOMMENE_DAUER_S = 23;

const SCHUTZREGEL_TEXT = "Conversation was stopped because the 'Religion and Politics' guardrail was triggered";
const NORMALES_ENDE = "Client disconnected: 1000";
const ANBIETER_FEHLER_TEXT = "Something broke";

const GESPRAECH = Object.freeze([
  { role: "agent", message: "Guten Tag, ich rufe wegen eines Termins am Dienstag an." },
  { role: "user", message: "Ja, Dienstag passt." },
]);

const MODELL_URTEIL = {
  summary: "Termin am Dienstag steht.",
  actionItems: [],
  objective_achieved: true,
  reached: "person",
  counterparty_answer: { kind: "agreed", text: "Der Termin steht.", quote: "Dienstag passt" },
};

const SCHUTZREGEL_SATZ = {
  de: "Nicht erledigt: Der Anruf wurde von der Inhaltsprüfung des Sprachdienstes beendet.",
  en: "Not done: the call was ended by the voice service's content check.",
  fr: "Non effectué : l'appel a été interrompu par le contrôle de contenu du service vocal.",
};

const FEHLER_SATZ = {
  de: "Nicht erledigt: Der Sprachdienst hat den Anruf wegen eines Fehlers beendet.",
  en: "Not done: the voice service ended the call because of an error.",
  fr: "Non effectué : le service vocal a interrompu l'appel à cause d'une erreur.",
};

const SCHUTZREGEL_PHRASE = {
  de: "die Inhaltsprüfung des Sprachdienstes hat den Anruf beendet",
  en: "the voice service's content check ended the call",
  fr: "le contrôle de contenu du service vocal a interrompu l'appel",
};

const FEHLER_PHRASE = {
  de: "der Sprachdienst hat den Anruf wegen eines Fehlers beendet",
  en: "the voice service ended the call because of an error",
  fr: "le service vocal a interrompu l'appel à cause d'une erreur",
};

const HEUTIGER_GRUND_UNGUELTIGES_ZIEL = "unreachable:invite-404-D11";
const KENNWORT_UNGUELTIGES_ZIEL = "unreachable";

function angenommenesGespraech(name, { status, terminationReason }) {
  return {
    conversation_id: `conv_${name}`,
    status,
    transcript: GESPRAECH,
    analysis: { call_successful: "unknown", data_collection_results: {} },
    metadata: { call_duration_secs: ANGENOMMENE_DAUER_S, termination_reason: terminationReason, error: null },
  };
}

const schutzregelGespraech = (name) => angenommenesGespraech(name, { status: "done", terminationReason: SCHUTZREGEL_TEXT });
const fehlerGespraech = (name) => angenommenesGespraech(name, { status: "failed", terminationReason: ANBIETER_FEHLER_TEXT });
const nichtAngenommen = (name) => ({ ...CONVERSATION_FAILED_INVALID_DESTINATION, conversation_id: `conv_${name}` });

const FAELLE = {
  schutzregel_de: { sprache: "de", gespraech: schutzregelGespraech },
  schutzregel_en: { sprache: "en", gespraech: schutzregelGespraech },
  schutzregel_fr: { sprache: "fr", gespraech: schutzregelGespraech },
  fehler_de: { sprache: "de", gespraech: fehlerGespraech },
  fehler_en: { sprache: "en", gespraech: fehlerGespraech },
  fehler_fr: { sprache: "fr", gespraech: fehlerGespraech },
  normal_getrennt: {
    sprache: "de",
    gespraech: (name) => angenommenesGespraech(name, { status: "done", terminationReason: NORMALES_ENDE }),
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
  },
  normal_leer: {
    sprache: "de",
    gespraech: (name) => angenommenesGespraech(name, { status: "done", terminationReason: "" }),
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
  },
  nicht_angenommen: { sprache: "de", gespraech: nichtAngenommen, nieAbgehoben: true },
  nicht_angenommen_sip: { sprache: "de", gespraech: nichtAngenommen, costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI },
  eingehend_schutzregel: { sprache: "de", gespraech: schutzregelGespraech, direction: "inbound", costProfile: KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI },
};

const callIdVon = (name) => `call_abbruch_${name}`;
const marke = (name) => `Auftrag ${name}.`;

function anrufZu(name, fall) {
  const angenommenUm = isoVor(ANGENOMMENE_DAUER_S);
  return seedCall({
    id: callIdVon(name),
    tenantId: BOOTSTRAP_TENANT_ID,
    provider: "telnyx",
    direction: fall.direction ?? "outbound",
    language: fall.sprache,
    goal: marke(name),
    status: "active",
    answeredAt: fall.nieAbgehoben ? null : angenommenUm,
    fristAbfrageAt: angenommenUm,
    startedAt: angenommenUm,
    maxDurationS: LANGE_HOECHSTDAUER_S,
    elevenlabsConversationId: `conv_${name}`,
    ...(fall.costProfile ? { costProfile: fall.costProfile } : {}),
  });
}

function gespraechZuPfad(pfad) {
  const name = Object.keys(FAELLE).find((key) => pfad.endsWith(`/conv_${key}`));
  if (!name) return { status: HTTP_NOT_FOUND, koerper: { detail: "unbekannt" } };
  return { status: HTTP_OK, koerper: FAELLE[name].gespraech(name) };
}

const modellAntwort = makeJsonMessage("msg_7656");

let modell;
let elevenlabs;
let srv;
let stand;

const anrufVon = (name) => stand.calls.find((call) => call.id === callIdVon(name));
const hinweisVon = (name) => stand.notifications.find((eintrag) => eintrag.callId === callIdVon(name));
const bewertungenVon = (name) => modell.anfragen.filter((anfrage) => anfrage.includes(marke(name)));

function istAbgeschlossen(st, name) {
  const call = st.calls.find((eintrag) => eintrag.id === callIdVon(name));
  if (!call || call.status === "active" || !call.billedAt) return false;
  return (st.notifications ?? []).some((eintrag) => eintrag.callId === call.id);
}

before(async (t) => {
  modell = await starteAnbieterServer(({ body, res, vermerke }) => {
    vermerke(body);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(modellAntwort([text(JSON.stringify(MODELL_URTEIL))])));
  });
  elevenlabs = await starteAufzeichnendeAttrappe(gespraechZuPfad);
  srv = await starteHermesAufPglite({
    env: {
      ANTHROPIC_BASE_URL: modell.url,
      ANTHROPIC_API_KEY: "test-7656-key",
      ELEVENLABS_API_BASE: elevenlabs.url,
      ELEVENLABS_API_KEY: "test-key",
      ELEVENLABS_RESULT_POLL_MS: SCHNELLER_ABRUF_MS,
      FRISTEN_TAKT_MS,
      RETENTION_DAYS: "30",
    },
    seed: seedState({
      tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel" }],
      settings: { allowSummaries: true },
      calls: Object.entries(FAELLE).map(([name, fall]) => anrufZu(name, fall)),
    }),
  });
  stand = await srv.warteBis(t, async () => {
    const st = await srv.leseSpeicher();
    return Object.keys(FAELLE).every((name) => istAbgeschlossen(st, name)) && st;
  });
}, { timeout: ZEITGRENZE_MS });

after(async () => {
  await srv?.stop();
  await elevenlabs?.schliesse();
  await modell?.close();
});

async function werkzeug(name, args = {}) {
  const antwort = await mcpPost(`${srv.localUrl}/mcp`, null, toolCall(name, args));
  return (await readToolResult(antwort)).structuredContent;
}

const ergebnisVon = (name) => werkzeug("get_call_result", { call_id: callIdVon(name), language: FAELLE[name].sprache });
const statusVon = (name) => werkzeug("get_call_status", { call_id: callIdVon(name), language: FAELLE[name].sprache });

async function listenEintragVon(name) {
  const { calls } = await werkzeug("list_calls", { language: FAELLE[name].sprache });
  return calls.find((eintrag) => eintrag.id === callIdVon(name));
}

for (const sprache of ["de", "en", "fr"]) {
  const name = `schutzregel_${sprache}`;

  test(`7656 K1: ausgehend, Schutzregel nach ${ANGENOMMENE_DAUER_S} s (${sprache}) -> nicht erledigt, content-guardrail, Ziel nicht erreicht`, async () => {
    const ergebnis = await ergebnisVon(name);
    assert.equal(ergebnis.result_state, "not_done", "ein von der Schutzregel beendeter Anruf ist nicht erledigt");
    assert.equal(ergebnis.result_reason, "content-guardrail", "der Grund nennt die Inhaltsprüfung des Sprachdienstes");
    assert.equal(ergebnis.objective_achieved, false, "das Ziel gilt nicht als erreicht");
  });

  test(`7656 K1: ausgehend, Schutzregel (${sprache}) -> list_calls fuehrt den Anruf als failed`, async () => {
    assert.equal((await listenEintragVon(name))?.status, "failed", "der abgebrochene Anruf steht als failed in der Liste");
  });

  test(`7656 K2: ausgehend, Schutzregel (${sprache}) -> result_summary ist leer, der Grund steht als Kennwort in result_reason`, async () => {
    const ergebnis = await ergebnisVon(name);
    assert.equal(anrufVon(name).summary ?? null, null, `die gespeicherte Zusammenfassung bleibt leer, war: ${anrufVon(name).summary}`);
    assert.equal(ergebnis.result_summary, null, `result_summary traegt keinen angehaengten Grundsatz, war: ${ergebnis.result_summary}`);
    assert.equal(ergebnis.objective_achieved, false);
    assert.equal(ergebnis.result_pending, false);
    assert.equal(ergebnis.result_reason, "content-guardrail");
  });

  test(`7656 K3: ausgehend, Schutzregel (${sprache}) -> Fehlergrund content-guardrail und Benachrichtigung nennt die Phrase`, async () => {
    assert.equal((await statusVon(name)).failure_reason, "content-guardrail", "get_call_status nennt den festen Hermes-Grund");
    const hinweis = hinweisVon(name)?.body ?? "";
    assert.ok(hinweis.includes(SCHUTZREGEL_PHRASE[sprache]), `die Benachrichtigung nennt die Inhaltsprüfung, war: ${hinweis}`);
    assert.ok(!hinweis.includes(SCHUTZREGEL_SATZ[sprache]), `die Benachrichtigung enthaelt nur den Statustext ohne angehaengten Grundsatz, war: ${hinweis}`);
    assert.ok(!hinweis.includes(SCHUTZREGEL_TEXT), "der Anbieter-Freitext erscheint nicht in der Benachrichtigung");
    assert.equal(hinweisVon(name)?.reason, "content-guardrail", "die Benachrichtigung nennt den Fehlergrund als Kennwort");
  });

  test(`7656 K3: ausgehend, Schutzregel (${sprache}) -> keine Bewertung durch Claude`, () => {
    assert.equal(bewertungenVon(name).length, 0, "ein abgebrochener Anruf wird nicht von Claude bewertet");
  });
}

for (const sprache of ["de", "en", "fr"]) {
  const name = `fehler_${sprache}`;

  test(`7656 K4: ausgehend, Anbieter meldet failed nach der Annahme (${sprache}) -> nicht erledigt, provider-error`, async () => {
    const ergebnis = await ergebnisVon(name);
    assert.equal(ergebnis.result_state, "not_done", "ein vom Anbieter abgebrochener Anruf ist nicht erledigt");
    assert.equal(ergebnis.result_reason, "provider-error", "der Grund nennt den Fehler des Sprachdienstes");
    assert.equal(ergebnis.objective_achieved, false, "das Ziel gilt nicht als erreicht");
    assert.equal(ergebnis.result_summary, null, `result_summary traegt keinen angehaengten Grundsatz, war: ${ergebnis.result_summary}`);
    assert.equal((await statusVon(name)).failure_reason, "provider-error", "get_call_status nennt den festen Hermes-Grund");
  });

  test(`7656 K4: ausgehend, Anbieter meldet failed nach der Annahme (${sprache}) -> Benachrichtigung nennt den Fehler des Sprachdienstes`, () => {
    const hinweis = hinweisVon(name)?.body ?? "";
    assert.ok(hinweis.includes(FEHLER_PHRASE[sprache]), `die Benachrichtigung nennt den Fehler des Sprachdienstes, war: ${hinweis}`);
    assert.ok(!hinweis.includes(FEHLER_SATZ[sprache]), `die Benachrichtigung enthaelt nur den Statustext ohne angehaengten Grundsatz, war: ${hinweis}`);
    assert.ok(!hinweis.includes(ANBIETER_FEHLER_TEXT), "der Anbieter-Freitext erscheint nicht in der Benachrichtigung");
    assert.equal(hinweisVon(name)?.reason, "provider-error", "die Benachrichtigung nennt den Fehlergrund als Kennwort");
  });
}

for (const name of ["normal_getrennt", "normal_leer"]) {
  test(`7656 K5: ${name} -> unveraendert completed, Ergebnis aus der Bewertung`, async () => {
    assert.equal(anrufVon(name).status, "completed");
    assert.equal(anrufVon(name).failureReason ?? null, null);
    assert.ok(bewertungenVon(name).length > 0, "ein normal beendeter Anruf wird weiter bewertet");
    const ergebnis = await ergebnisVon(name);
    assert.equal(ergebnis.result_state, "done_confirmed");
    assert.equal(ergebnis.result_reason, null);
    assert.equal(ergebnis.objective_achieved, true);
  });
}

function ohneNeuenGrundSatz(zusammenfassung) {
  return [SCHUTZREGEL_SATZ.de, FEHLER_SATZ.de].every((satz) => !String(zusammenfassung).includes(satz));
}

test("7656 K6: nicht angenommen (Dauer 0) -> heutiger Fehlergrund, no-answer und das Kennwort statt eines Fehlschlagsatzes", async () => {
  const call = anrufVon("nicht_angenommen");
  assert.equal(call.status, "failed");
  assert.equal(call.failureReason, HEUTIGER_GRUND_UNGUELTIGES_ZIEL);
  assert.equal(call.summary ?? null, null, "es wird keine Zusammenfassung mit Grund-Satz gespeichert");
  const ergebnis = await ergebnisVon("nicht_angenommen");
  assert.equal(ergebnis.result_state, "not_done");
  assert.equal(ergebnis.result_reason, "no-answer");
  assert.equal(ergebnis.result_summary, null, "ein nicht angenommener Anruf traegt keinen Fehlschlagsatz in result_summary");
  assert.equal(ergebnis.failure_reason, KENNWORT_UNGUELTIGES_ZIEL, "get_call_result liefert das Kennwort des Fehlschlags");
  assert.equal(hinweisVon("nicht_angenommen")?.reason, KENNWORT_UNGUELTIGES_ZIEL, "die Benachrichtigung nennt dasselbe Kennwort, ohne die Einzelheiten des Anbieters");
});

test("7656 K6: nicht angenommen (Dauer 0) unter Telnyx-SIP-Politik -> kein neuer Grund, Ergebnis wie heute", async () => {
  const call = anrufVon("nicht_angenommen_sip");
  assert.equal(call.status, "failed");
  assert.equal(call.failureReason ?? null, null, "der Anker bleibt beim Traeger, ein Fehlergrund entsteht wie heute nicht");
  assert.equal(call.summary ?? null, null, "es wird keine Zusammenfassung mit Grund-Satz gespeichert");
  const ergebnis = await ergebnisVon("nicht_angenommen_sip");
  assert.equal(ergebnis.result_reason, null);
  assert.ok(ohneNeuenGrundSatz(ergebnis.result_summary), `kein neuer Grund-Satz: ${ergebnis.result_summary}`);
});

test("7656 K7: eingehend, Schutzregel -> unveraendert completed, kein Fehlergrund, Zusammenfassung bleibt, Transkript ist geloescht", () => {
  const call = anrufVon("eingehend_schutzregel");
  assert.equal(call.status, "completed");
  assert.equal(call.failureReason ?? null, null);
  assert.deepEqual(call.transcript, [], "mit gespeicherter Zusammenfassung ist das Transkript geloescht");
  assert.equal(call.summary, MODELL_URTEIL.summary);
});

const RESULT_REASON_WERTE = "result_reason (menu-only, mailbox, no-answer, declined, content-guardrail, provider-error or null)";

test("7656 K9: die Beschreibung von get_call_result nennt content-guardrail und provider-error als Werte von result_reason", async () => {
  const antwort = await mcpPost(`${srv.localUrl}/mcp`, null, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  const { tools } = await readToolResult(antwort);
  const beschreibung = tools.find((werkzeug) => werkzeug.name === "get_call_result")?.description ?? "";
  assert.ok(beschreibung.includes(RESULT_REASON_WERTE), `die Werteliste von result_reason nennt die neuen Gruende, war: ${beschreibung}`);
});
