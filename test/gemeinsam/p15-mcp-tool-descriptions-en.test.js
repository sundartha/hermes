import { test } from "node:test";
import assert from "node:assert/strict";
import { GERMAN_STOPWORDS } from "../gemeinsam/deutsch-erkennung.mjs";
import { captureToolDescriptions } from "../gemeinsam/werkzeug-registrierung.js";

const NON_EMPHASIS_TOKENS = new Set(["AI", "KYC", "XX", "JSON", "ID"]);
const CAPS_TOKEN = /\b[A-Z]{2,}\b/g;

function capsMarkersOf(text) {
  return (text.match(CAPS_TOKEN) || []).filter((t) => !NON_EMPHASIS_TOKENS.has(t));
}

const EXPECTED_MARKERS = {
  place_call: ["NOT", "NOT", "ALWAYS"],
  "place_call.to": ["EXACTLY", "NEVER"],
  "place_call.objective": ["ONE", "NO", "ALWAYS", "FIRST", "NOT"],
  "place_call.opening_sentence": ["ONE", "VERBATIM", "NO", "NO", "NO", "NO", "NO", "NO", "ONLY"],
  "place_call.recipient_name": [],
  "place_call.briefing": ["SUMMARISE", "NO", "KNOW"],
  "place_call.constraints": [],
  "place_call.mandate": ["MANDATE", "ITSELF", "NOTHING", "NO", "ALWAYS"],
  "place_call.mandate.decide_freely": ["WITHOUT", "WITHOUT", "NOT"],
  "place_call.mandate.fallback_order": [],
  "place_call.mandate.on_out_of_scope": ["OUTSIDE", "ONLY"],
  "place_call.context": ["BACKGROUND", "NEVER", "NO"],
  "place_call.context.summary": [],
  "place_call.context.key_facts": ["NO"],
  "place_call.context.recipient_relationship": [],
  "place_call.context.desired_outcome": [],
  "place_call.context.open_questions": ["BEFORE"],
  "place_call.language": ["REQUIRED", "REJECTED"],
  "place_call.diagnostic": ["OWN", "NOT", "ONLY"],
  get_call_status: [],
  "get_call_status.call_id": [],
  "get_call_status.language": ["REQUIRED", "REJECTED"],
  get_call_result: ["NEVER"],
  "get_call_result.call_id": [],
  "get_call_result.language": ["REQUIRED", "REJECTED"],
  cancel_call: ["NOT"],
  "cancel_call.call_id": [],
  get_agent_number: [],
  "get_agent_number.language": ["REQUIRED", "REJECTED"],
  list_calls: [],
  "list_calls.language": ["REQUIRED", "REJECTED"],
  check_inbox: ["CONSUMING", "NOT", "NOT"],
  "check_inbox.include_seen": ["NO"],
  list_action_items: [],
  get_agent_status: [],
  "get_agent_status.language": ["REQUIRED", "REJECTED"],
};

test("O14: keine der MCP-Tool-/Feld-Beschreibungen enthaelt noch deutschen Text", () => {
  const descriptions = captureToolDescriptions();
  assert.ok(descriptions.size > 0, "es wurden ueberhaupt Beschreibungen eingesammelt");
  for (const [pathName, description] of descriptions)
    assert.doesNotMatch(description, GERMAN_STOPWORDS, `${pathName} ist englisch`);
});

test("O14: die Stopwortliste ist byte-gepinnt (Aufweichen ist verboten)", () => {
  assert.equal(
    GERMAN_STOPWORDS.source,
    "Guten Tag|Hallo|kann gerade nicht|Anruf|Gegenseite|Bitte spaeter erneut|Nachricht|Ungueltige|Anmeldung fehlgeschlagen|Sitzung abgelaufen|Grund|Besitzer|Auftrag",
  );
});

test("O14: die Emphase-Marker sind je Beschreibung nach Anzahl UND Reihenfolge erhalten", () => {
  const descriptions = captureToolDescriptions();
  assert.deepEqual(
    [...descriptions.keys()].sort(),
    Object.keys(EXPECTED_MARKERS).sort(),
    "die Menge der Beschreibungs-Pfade ist unveraendert",
  );
  for (const [pathName, expected] of Object.entries(EXPECTED_MARKERS))
    assert.deepEqual(capsMarkersOf(descriptions.get(pathName)), expected, pathName);
});

test("O14: die Negativ-Beispiele der Qualitaets-Kette stehen woertlich in der EN-Fassung", () => {
  const descriptions = captureToolDescriptions();
  const objective = descriptions.get("place_call.objective");
  assert.match(objective, /NO bare-infinitive stub like 'Book an appointment'/);
  assert.match(objective, /not spoken as the greeting/);
  assert.match(objective, /ask the user FIRST/);
  const decideFreely = descriptions.get("place_call.mandate.decide_freely");
  assert.match(decideFreely, /Hard prohibitions do NOT belong here/);
});

test("LANG-15 - place_call.language nennt keine Sprachliste, lehnt formfalsche Codes ab und bleibt von der Offenlegung getrennt", () => {
  const text = captureToolDescriptions().get("place_call.language");
  assert.ok(text, "der Pfad existiert");
  assert.doesNotMatch(text, /one of:/);
  assert.match(text, /REJECTED/);
  assert.match(text, /disclosure/i);
});

const EXPECTED_CONSULT_MARKERS = {
  await_call_event: ["REPEATEDLY", "NEVER"],
  "await_call_event.call_id": [],
  "await_call_event.after_event_id": [],
  answer_consult: ["FIRST", "THEN", "SHORT", "REJECTED", "NOT"],
  "answer_consult.call_id": [],
  "answer_consult.event_id": [],
  "answer_consult.status": [],
  "answer_consult.answers": [],
};

test("O14/AL-P13: die Consult-Werkzeuge erscheinen nur mit Faehigkeit - und sind englisch", () => {
  const withConsult = captureToolDescriptions({ consultAllowed: true });
  for (const pathName of Object.keys(EXPECTED_CONSULT_MARKERS)) {
    assert.ok(!captureToolDescriptions().has(pathName), `${pathName} fehlt ohne Faehigkeit`);
    assert.ok(withConsult.has(pathName), `${pathName} erscheint mit Faehigkeit`);
    assert.doesNotMatch(withConsult.get(pathName), GERMAN_STOPWORDS, `${pathName} ist englisch`);
  }
});

test("O14/AL-P13: die Emphase der Consult-Werkzeuge ist nach Anzahl UND Reihenfolge gepinnt", () => {
  const withConsult = captureToolDescriptions({ consultAllowed: true });
  for (const [pathName, expected] of Object.entries(EXPECTED_CONSULT_MARKERS))
    assert.deepEqual(capsMarkersOf(withConsult.get(pathName)), expected, pathName);
  assert.deepEqual(capsMarkersOf(withConsult.get("place_call")), EXPECTED_MARKERS.place_call);
  assert.ok(withConsult.get("place_call").startsWith(captureToolDescriptions().get("place_call")));
});
