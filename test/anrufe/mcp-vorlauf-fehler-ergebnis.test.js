import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { toolErrorText, pickTranscript } from "../../src/mcp-tools.js";
import { MCP_TEXTS, MCP_ERROR_CODE } from "../../src/i18n/mcp-texts.ts";

const DE = MCP_TEXTS.de;
const EN_LETZTER_AUSWEG = MCP_TEXTS.en.errors[MCP_ERROR_CODE.UPSTREAM_UNREACHABLE];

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
  assert.equal(toolErrorText({ code: MCP_ERROR_CODE.NOT_FOUND }, DE), DE.errors[MCP_ERROR_CODE.NOT_FOUND]);
  const mitFeld = toolErrorText({ code: MCP_ERROR_CODE.RESTRICTED_CREDENTIAL, field: "kontakt.pin" }, DE);
  assert.equal(mitFeld, DE.errors[MCP_ERROR_CODE.RESTRICTED_CREDENTIAL]("kontakt.pin"));
  assert.ok(mitFeld.includes("kontakt.pin"));
});

test("Fehlertext: Ablehnungsgrund nur als Text, bekannt oder unbekannt mit bereinigter Warnung", () => {
  assert.equal(toolErrorText({ reason: "frozen" }, DE), DE.denials.frozen);
  mitStummerKonsole(({ warn }) => {
    const text = toolErrorText({ reason: `Neu-Grund_X!9${"a".repeat(60)}` }, DE);
    assert.equal(text, DE.errors[MCP_ERROR_CODE.DENIAL_UNKNOWN]);
    assert.equal(warn.calls.length, 1);
    assert.deepEqual(warn.calls[0].arguments, ["[mcp] unbekannter Ablehnungsgrund:", `neugrund_x${"a".repeat(30)}`]);
  });
  mitStummerKonsole(() => {
    assert.equal(toolErrorText({ reason: 7 }, DE), DE.errors[MCP_ERROR_CODE.UPSTREAM_UNREACHABLE]);
  });
});

test("Fehlertext: Eingabehinweis und HTTP-Klassen in fester Reihenfolge", () => {
  assert.equal(toolErrorText({ inputHint: "Nummer fehlt", httpStatus: 404 }, DE), "Nummer fehlt");
  assert.equal(toolErrorText({ httpStatus: 404 }, DE), DE.errors[MCP_ERROR_CODE.NOT_FOUND]);
  assert.equal(toolErrorText({ httpStatus: 403 }, DE), DE.errors[MCP_ERROR_CODE.NOT_PERMITTED]);
  assert.equal(toolErrorText({ httpStatus: 429 }, DE), DE.errors[MCP_ERROR_CODE.TOO_MANY_REQUESTS]);
  assert.equal(toolErrorText({ httpStatus: 400 }, DE), DE.errors[MCP_ERROR_CODE.REQUEST_REJECTED]);
  assert.equal(toolErrorText({ httpStatus: 499 }, DE), DE.errors[MCP_ERROR_CODE.REQUEST_REJECTED]);
  mitStummerKonsole(() => {
    assert.equal(toolErrorText({ httpStatus: 399 }, DE), DE.errors[MCP_ERROR_CODE.UPSTREAM_UNREACHABLE]);
    assert.equal(toolErrorText({ httpStatus: 500 }, DE), DE.errors[MCP_ERROR_CODE.UPSTREAM_UNREACHABLE]);
  });
});

test("Fehlertext: unbekannter Fehler meldet Name und Nachricht ins Protokoll, Nutzer sieht den neutralen Text", () => {
  mitStummerKonsole(({ fehler }) => {
    const err = Object.assign(new Error("boom"), { name: "SeltsamFehler" });
    assert.equal(toolErrorText(err, DE), DE.errors[MCP_ERROR_CODE.UPSTREAM_UNREACHABLE]);
    assert.deepEqual(fehler.calls[0].arguments, ["[mcp] Tool-Fehler ohne bekannte Kennung:", "SeltsamFehler", "boom"]);
    assert.equal(toolErrorText(null, DE), DE.errors[MCP_ERROR_CODE.UPSTREAM_UNREACHABLE]);
    assert.equal(toolErrorText(undefined, DE), DE.errors[MCP_ERROR_CODE.UPSTREAM_UNREACHABLE]);
    assert.equal(toolErrorText("text", DE), DE.errors[MCP_ERROR_CODE.UPSTREAM_UNREACHABLE]);
  });
});

test("Fehlertext: ohne Tabellen oder mit leerem Text bleibt der englische Letzte-Auswahl-Text", () => {
  mitStummerKonsole(() => {
    assert.equal(toolErrorText(new Error("x")), EN_LETZTER_AUSWEG);
    assert.equal(toolErrorText({ code: "k" }, { errors: { k: "   " } }), EN_LETZTER_AUSWEG);
    assert.equal(toolErrorText({ code: "k" }, { errors: { k: "" } }), EN_LETZTER_AUSWEG);
    assert.equal(toolErrorText({ code: "k" }, { errors: { k: () => "" } }), EN_LETZTER_AUSWEG);
  });
  assert.equal(toolErrorText({ code: "k" }, { errors: { k: " ok " } }), " ok ");
});

const FERTIG = { status: "completed", answeredAt: "2026-01-01T10:00:00Z", transcript: [] };

test("Ergebnis: Zusammenfassung nimmt das erste nicht leere von Summary, Fehlertext, Wartetext", () => {
  const fehlgeschlagen = { ...FERTIG, status: "failed", failureReason: "not-placed:start-403" };
  const fehltext = DE.callFailedSummary("not-placed:start-403");
  assert.ok(fehltext);
  assert.equal(pickTranscript("c1", { ...fehlgeschlagen, summary: "Termin steht" }, DE).result_summary, "Termin steht");
  assert.equal(pickTranscript("c1", { ...fehlgeschlagen, summary: "" }, DE).result_summary, fehltext);
  assert.equal(pickTranscript("c1", { ...fehlgeschlagen, summary: null }, DE).result_summary, fehltext);
  assert.equal(pickTranscript("c1", { ...FERTIG, summary: "" }, MCP_TEXTS.en).result_summary, MCP_TEXTS.en.awaitSummary);
  assert.equal(pickTranscript("c1", { ...FERTIG, summary: "" }, { ...DE, awaitSummary: "" }).result_summary, DE.awaitSummary);
  assert.equal(pickTranscript("c1", { ...FERTIG, summary: "" }).result_summary, DE.awaitSummary);
});

test("Ergebnis: leere Karte bleibt null, Text in Ergebnis und naechstem Schritt wird maskiert", () => {
  const leer = pickTranscript("c1", { ...FERTIG, summary: "x", result: null }, DE);
  assert.equal(leer.outcome, null);
  assert.equal(leer.next_step, null);
  const karte = pickTranscript(
    "c1",
    {
      ...FERTIG,
      summary: "x",
      result: { outcome: "Karte 4111 1111 1111 1111 genannt", nextStep: "Karte 4111 1111 1111 1111 pruefen" },
    },
    DE,
  );
  assert.equal(karte.outcome, "Karte ****1111 genannt");
  assert.equal(karte.next_step, "Karte ****1111 pruefen");
});
