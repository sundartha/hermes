import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { toolErrorText, pickTranscript } from "../../src/mcp/mcp-tools.js";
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

test("Ergebnis: Zusammenfassung nur mit ausgewertetem Ergebnis, sonst leer mit result_pending ausser bei Fehlschlag", () => {
  const fehlgeschlagen = { ...FERTIG, status: "failed", failureReason: "not-placed:start-403" };
  const ergebnis = { outcome: "Termin steht", nextStep: null };
  const termin = pickTranscript("c1", { ...fehlgeschlagen, summary: "Termin steht", result: ergebnis });
  assert.equal(termin.result_summary, "Termin steht");
  assert.equal(termin.result_pending, false);
  const ausgewertet = pickTranscript("c1", { ...FERTIG, summary: "Termin steht", objectiveAchieved: true });
  assert.equal(ausgewertet.result_summary, "Termin steht", "ein boolesches objectiveAchieved gilt als ausgewertetes Ergebnis");
  assert.equal(ausgewertet.result_pending, false);
  const vorlaeufigGescheitert = pickTranscript("c1", { ...fehlgeschlagen, summary: "Termin steht" });
  assert.equal(vorlaeufigGescheitert.result_summary, null, "eine vorlaeufige Zusammenfassung ohne Ergebnis wird nicht gezeigt, auch kein Fehlertext");
  assert.equal(vorlaeufigGescheitert.result_pending, false, "ein gescheiterter Anruf wartet auf kein Ergebnis");
  const vorlaeufig = pickTranscript("c1", { ...FERTIG, auswertung: "offen", summary: "Vorlaeufig vom Anbieter" });
  assert.equal(vorlaeufig.result_summary, null, "ohne Ergebnis liefert das Ergebnis keine vorlaeufige Zusammenfassung und keinen Wartetext");
  assert.equal(vorlaeufig.result_pending, true, "steht die Auswertung aus, wartet ein abgeschlossener Anruf auf sie");
  for (const summary of ["", null]) {
    const gescheitert = pickTranscript("c1", { ...fehlgeschlagen, summary });
    assert.equal(gescheitert.result_summary, null);
    assert.equal(gescheitert.result_pending, false);
    const fertig = pickTranscript("c1", { ...FERTIG, auswertung: "offen", summary });
    assert.equal(fertig.result_summary, null);
    assert.equal(fertig.result_pending, true);
  }
});

test("Ergebnis: leere Karte bleibt null, Text in Ergebnis und naechstem Schritt wird maskiert", () => {
  const leer = pickTranscript("c1", { ...FERTIG, summary: "x", result: null });
  assert.equal(leer.outcome, null);
  assert.equal(leer.next_step, null);
  const karte = pickTranscript(
    "c1",
    {
      ...FERTIG,
      summary: "x",
      result: { outcome: "Karte 4111 1111 1111 1111 genannt", nextStep: "Karte 4111 1111 1111 1111 pruefen" },
    },
  );
  assert.equal(karte.outcome, "Karte ****1111 genannt");
  assert.equal(karte.next_step, "Karte ****1111 pruefen");
});
