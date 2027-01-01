import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { toolErrorText, pickTranscript } from "../../src/mcp/mcp-tools.ts";
const CODE = {
  NOT_FOUND: "not_found",
  NOT_PERMITTED: "not_permitted",
  TOO_MANY_REQUESTS: "too_many_requests",
  REQUEST_REJECTED: "request_rejected",
  UPSTREAM_UNREACHABLE: "upstream_unreachable",
  DENIAL_UNKNOWN: "denial_unknown",
  RESTRICTED_CREDENTIAL: "restricted_credential",
};
const FEHLERTEXT = {
  [CODE.NOT_FOUND]: "No call with this ID was found for your account. list_calls shows the recent calls.",
  [CODE.NOT_PERMITTED]: "This action is not available for your Hermes account.",
  [CODE.TOO_MANY_REQUESTS]: "Too many requests in a short time. Please try again in a minute.",
  [CODE.REQUEST_REJECTED]: "The request was rejected. Please check the input and try again.",
  [CODE.UPSTREAM_UNREACHABLE]: "The phone agent is currently unavailable. Please try again later.",
  [CODE.DENIAL_UNKNOWN]:
    "The call was refused by a safety or account check. No call was placed. Details are " +
    "shown in the Hermes dashboard.",
};
const TEXT_ANRUFPAUSE =
  "Outbound calls are temporarily paused by the Hermes operator. No call was placed. " +
  "Please try again later.";
const TEXT_ZUGANGSDATEN_IM_FELD =
  "Not sent: the field kontakt.pin contains what looks like a credential (password, PIN, " +
  "one-time code, key, or token). Hermes does not accept credentials - remove it and try again.";

function mitStummerKonsole(lauf) {
  const warn = mock.method(console, "warn", () => {});
  const fehler = mock.method(console, "error", () => {});
  try {
    return lauf();
  } finally {
    warn.mock.restore();
    fehler.mock.restore();
  }
}

test("Fehlertext: bekannte Kennung liefert ihren Text, eine Textfunktion bekommt das Feld", () => {
  assert.equal(toolErrorText({ code: CODE.NOT_FOUND }), FEHLERTEXT[CODE.NOT_FOUND]);
  const mitFeld = toolErrorText({ code: CODE.RESTRICTED_CREDENTIAL, field: "kontakt.pin" });
  assert.equal(mitFeld, TEXT_ZUGANGSDATEN_IM_FELD);
  assert.ok(mitFeld.includes("kontakt.pin"));
});

test("Fehlertext: ein bekannter Ablehnungsgrund liefert seinen Text", () => {
  assert.equal(toolErrorText({ reason: "frozen" }), TEXT_ANRUFPAUSE);
});

test("Fehlertext: ein unbekannter Ablehnungsgrund ergibt den neutralen Text, seine Nummer und sein Zeilenumbruch stehen auch nicht im Protokoll", (t) => {
  const zeilen = [];
  for (const art of ["log", "warn", "error"]) t.mock.method(console, art, (...teile) => zeilen.push(teile.join(" ")));
  const text = toolErrorText({ reason: "neuer_grund +4915112345678\n[mcp] erfunden" });
  assert.equal(text, FEHLERTEXT[CODE.DENIAL_UNKNOWN]);
  assert.doesNotMatch(zeilen.join(""), /4915112345678|\n/);
});

test("Fehlertext: kein wörtlicher Eingabehinweis, HTTP-Klassen in fester Reihenfolge", () => {
  assert.equal(
    toolErrorText({ inputHint: "Nummer fehlt", httpStatus: 404 }),
    FEHLERTEXT[CODE.NOT_FOUND],
    "ein Satz vom Server wird nicht wörtlich gezeigt, es gilt die HTTP-Klasse",
  );
  assert.equal(toolErrorText({ httpStatus: 404 }), FEHLERTEXT[CODE.NOT_FOUND]);
  assert.equal(toolErrorText({ httpStatus: 403 }), FEHLERTEXT[CODE.NOT_PERMITTED]);
  assert.equal(toolErrorText({ httpStatus: 429 }), FEHLERTEXT[CODE.TOO_MANY_REQUESTS]);
  assert.equal(toolErrorText({ httpStatus: 400 }), FEHLERTEXT[CODE.REQUEST_REJECTED]);
  assert.equal(toolErrorText({ httpStatus: 499 }), FEHLERTEXT[CODE.REQUEST_REJECTED]);
  mitStummerKonsole(() => {
    assert.equal(toolErrorText({ httpStatus: 399 }), FEHLERTEXT[CODE.UPSTREAM_UNREACHABLE]);
    assert.equal(toolErrorText({ httpStatus: 500 }), FEHLERTEXT[CODE.UPSTREAM_UNREACHABLE]);
  });
});

for (const { name, fehler } of [
  { name: "ein Fehler ohne Kennung", fehler: Object.assign(new Error("boom"), { name: "SeltsamFehler" }) },
  { name: "eine unbekannte Kennung", fehler: { code: "k" } },
  { name: "ein Ablehnungsgrund, der kein Text ist", fehler: { reason: 7 } },
  { name: "null", fehler: null },
  { name: "undefined", fehler: undefined },
  { name: "ein bloßer Text", fehler: "text" },
])
  test(`Fehlertext: ${name} zeigt dem Nutzer den neutralen Text`, () => {
    mitStummerKonsole(() => assert.equal(toolErrorText(fehler), FEHLERTEXT[CODE.UPSTREAM_UNREACHABLE]));
  });

const FERTIG = { status: "completed", answeredAt: "2026-01-01T10:00:00Z", transcript: [] };
const GESCHEITERT = { ...FERTIG, status: "failed", failureReason: "not-placed:start-403" };
const ERGEBNIS = { reached: "person", counterpartyAnswer: null, nextSteps: [] };

for (const { name, anruf, erwartet } of [
  { name: "steht die Auswertung aus, fehlt die vorläufige Zusammenfassung und das Ergebnis gilt als offen", anruf: { ...FERTIG, auswertung: "offen", summary: "Vorläufig vom Anbieter" }, erwartet: { result_summary: null, result_pending: true } },
  { name: "steht die Auswertung aus und gibt es keine Zusammenfassung, gilt das Ergebnis als offen", anruf: { ...FERTIG, auswertung: "offen", summary: null }, erwartet: { result_summary: null, result_pending: true } },
  { name: "ein ausgewerteter Anruf zeigt seine Zusammenfassung", anruf: { ...FERTIG, summary: "Termin steht", result: ERGEBNIS }, erwartet: { result_summary: "Termin steht", result_pending: false } },
  { name: "ein gescheiterter Anruf mit Ergebnis zeigt seine Zusammenfassung", anruf: { ...GESCHEITERT, summary: "Termin steht", result: ERGEBNIS }, erwartet: { result_summary: "Termin steht", result_pending: false } },
  { name: "ein gescheiterter Anruf ohne Ergebnis zeigt keine vorläufige Zusammenfassung und wartet auf nichts", anruf: { ...GESCHEITERT, summary: "Termin steht" }, erwartet: { result_summary: null, result_pending: false } },
  { name: "ein gescheiterter Anruf mit leerer Zusammenfassung wartet auf nichts", anruf: { ...GESCHEITERT, summary: "" }, erwartet: { result_summary: null, result_pending: false } },
])
  test(`Ergebnis: ${name}`, () => {
    const { result_summary, result_pending } = pickTranscript("c1", anruf);
    assert.deepEqual({ result_summary, result_pending }, erwartet);
  });

test("Ergebnis: ohne Auswertung gibt es weder eine Antwort der Gegenseite noch nächste Schritte", () => {
  const { counterparty_answer, next_steps } = pickTranscript("c1", { ...FERTIG, summary: "x", result: null });
  assert.deepEqual({ counterparty_answer, next_steps }, { counterparty_answer: null, next_steps: [] });
});

test("Ergebnis: eine Kartennummer in der Antwort der Gegenseite ist maskiert", () => {
  const result = { ...ERGEBNIS, counterpartyAnswer: { kind: "agreed", text: "Karte 4111 1111 1111 1111 genannt" } };
  assert.equal(pickTranscript("c1", { ...FERTIG, summary: "x", result }).counterparty_answer.text, "Karte ****1111 genannt");
});
