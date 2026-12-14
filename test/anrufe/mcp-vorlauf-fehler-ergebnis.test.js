import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { toolErrorText, pickTranscript } from "../../src/mcp-tools.js";
import { localeFor } from "../../src/i18n/locales.ts";

const ANSICHT_EN = localeFor("en").anrufAnsicht;
const STANDARD_WARTETEXT = localeFor("de").anrufAnsicht?.awaitSummary;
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
const EN_LETZTER_AUSWEG = FEHLERTEXT[CODE.UPSTREAM_UNREACHABLE];

function mitStummerKonsole(lauf) {
  const warn = mock.method(console, "warn", () => {});
  const fehler = mock.method(console, "error", () => {});
  try {
    return lauf({ warn: warn.mock, fehler: fehler.mock });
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

test("Fehlertext: eine Kennung, die kein Text ist, passt nicht als Schluessel", () => {
  mitStummerKonsole(() => {
    assert.equal(toolErrorText({ code: [CODE.NOT_FOUND] }), FEHLERTEXT[CODE.UPSTREAM_UNREACHABLE]);
  });
});

test("Fehlertext: Ablehnungsgrund nur als Text, bekannt oder unbekannt mit bereinigter Warnung", () => {
  assert.equal(toolErrorText({ reason: "frozen" }), TEXT_ANRUFPAUSE);
  mitStummerKonsole(({ warn }) => {
    const text = toolErrorText({ reason: `Neu-Grund_X!9${"a".repeat(60)}` });
    assert.equal(text, FEHLERTEXT[CODE.DENIAL_UNKNOWN]);
    assert.equal(warn.calls.length, 1);
    assert.deepEqual(warn.calls[0].arguments, ["[mcp] unbekannter Ablehnungsgrund:", `neugrund_x${"a".repeat(30)}`]);
  });
  mitStummerKonsole(() => {
    assert.equal(toolErrorText({ reason: 7 }), FEHLERTEXT[CODE.UPSTREAM_UNREACHABLE]);
  });
});

test("Fehlertext: Eingabehinweis und HTTP-Klassen in fester Reihenfolge", () => {
  assert.equal(toolErrorText({ inputHint: "Nummer fehlt", httpStatus: 404 }), "Nummer fehlt");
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

test("Fehlertext: unbekannter Fehler meldet Name und Nachricht ins Protokoll, Nutzer sieht den neutralen Text", () => {
  mitStummerKonsole(({ fehler }) => {
    const err = Object.assign(new Error("boom"), { name: "SeltsamFehler" });
    assert.equal(toolErrorText(err), FEHLERTEXT[CODE.UPSTREAM_UNREACHABLE]);
    assert.deepEqual(fehler.calls[0].arguments, ["[mcp] Tool-Fehler ohne bekannte Kennung:", "SeltsamFehler", "boom"]);
    assert.equal(toolErrorText(null), FEHLERTEXT[CODE.UPSTREAM_UNREACHABLE]);
    assert.equal(toolErrorText(undefined), FEHLERTEXT[CODE.UPSTREAM_UNREACHABLE]);
    assert.equal(toolErrorText("text"), FEHLERTEXT[CODE.UPSTREAM_UNREACHABLE]);
  });
});

test("Fehlertext: ohne Fehlerobjekt bleibt der englische Letzte-Auswahl-Text", () => {
  mitStummerKonsole(() => {
    assert.equal(toolErrorText(new Error("x")), EN_LETZTER_AUSWEG);
    assert.equal(toolErrorText({ code: "k" }), EN_LETZTER_AUSWEG);
  });
});

const FERTIG = { status: "completed", answeredAt: "2026-01-01T10:00:00Z", transcript: [] };

test("Ergebnis: Zusammenfassung nimmt das erste nicht leere von Summary mit Ergebnis, Fehlertext, Wartetext", () => {
  assert.ok(ANSICHT_EN, "localeFor(\"en\").anrufAnsicht traegt Wartetext und Fehlschlagsatz der Anrufansicht");
  assert.ok(STANDARD_WARTETEXT, "localeFor(\"de\").anrufAnsicht traegt den deutschen Wartetext");
  const fehlgeschlagen = { ...FERTIG, status: "failed", failureReason: "not-placed:start-403" };
  const fehltext = ANSICHT_EN.callFailedSummary("not-placed:start-403");
  const ergebnis = { outcome: "Termin steht", nextStep: null };
  assert.ok(fehltext);
  assert.equal(pickTranscript("c1", { ...fehlgeschlagen, summary: "Termin steht", result: ergebnis }, ANSICHT_EN).result_summary, "Termin steht");
  assert.equal(
    pickTranscript("c1", { ...fehlgeschlagen, summary: "Termin steht" }, ANSICHT_EN).result_summary,
    fehltext,
    "eine vorlaeufige Zusammenfassung ohne Ergebnis wird nicht gezeigt",
  );
  assert.equal(
    pickTranscript("c1", { ...FERTIG, summary: "Vorlaeufig vom Anbieter" }, ANSICHT_EN).result_summary,
    ANSICHT_EN.awaitSummary,
    "ohne Ergebnis zeigt das Ergebnis den Wartetext statt der vorlaeufigen Zusammenfassung",
  );
  assert.equal(pickTranscript("c1", { ...fehlgeschlagen, summary: "" }, ANSICHT_EN).result_summary, fehltext);
  assert.equal(pickTranscript("c1", { ...fehlgeschlagen, summary: null }, ANSICHT_EN).result_summary, fehltext);
  assert.equal(pickTranscript("c1", { ...FERTIG, summary: "" }, ANSICHT_EN).result_summary, ANSICHT_EN.awaitSummary);
  assert.equal(pickTranscript("c1", { ...FERTIG, summary: "" }, { ...ANSICHT_EN, awaitSummary: "" }).result_summary, STANDARD_WARTETEXT);
  assert.equal(pickTranscript("c1", { ...FERTIG, summary: "" }).result_summary, STANDARD_WARTETEXT);
});

test("Ergebnis: leere Karte bleibt null, Text in Ergebnis und naechstem Schritt wird maskiert", () => {
  const leer = pickTranscript("c1", { ...FERTIG, summary: "x", result: null }, ANSICHT_EN);
  assert.equal(leer.outcome, null);
  assert.equal(leer.next_step, null);
  const karte = pickTranscript(
    "c1",
    {
      ...FERTIG,
      summary: "x",
      result: { outcome: "Karte 4111 1111 1111 1111 genannt", nextStep: "Karte 4111 1111 1111 1111 pruefen" },
    },
    ANSICHT_EN,
  );
  assert.equal(karte.outcome, "Karte ****1111 genannt");
  assert.equal(karte.next_step, "Karte ****1111 pruefen");
});
