import { test } from "node:test";
import assert from "node:assert/strict";
import * as question from "../../src/consult/question.ts";
import { hasOpenInCallConsult } from "../../src/store/eingang.js";
import * as ops from "../../src/store/state-ops.js";

test("AL-P14-13: Anfuehrungszeichen und die zitierte Spanne werden entfernt", () => {
  const cleaned = question.sanitizeConsultQuestion(
    'Er sagt "wir haben nur noch Freitag frei" - passt das?',
    [],
  );
  assert.ok(cleaned);
  assert.ok(!/["'„“”«»‚‘’]/.test(cleaned), `Anfuehrungszeichen uebrig: ${cleaned}`);
  assert.ok(!cleaned.includes("nur noch Freitag frei"), `Zitat uebrig: ${cleaned}`);
});

test("AL-P14-14: eine woertlich wiederholte Wortfolge des Anrufers wird abgelehnt", () => {
  const transcript = [
    { role: "agent", text: "Wann haetten Sie denn Zeit?" },
    { role: "caller", text: "Wir haben diese Woche nur noch am Freitag einen Platz frei." },
  ];
  const verbatim = "Frage: wir haben diese Woche nur noch am Freitag einen Platz frei?";
  assert.equal(question.sanitizeConsultQuestion(verbatim, transcript), null);
  assert.ok(question.sanitizeConsultQuestion("Ist Freitag akzeptabel?", transcript));
});

test("AL-P14-15: eine zu lange Frage wird an der Wortgrenze gekappt", () => {
  const long = `${"Wort ".repeat(80)}Ende`;
  const cleaned = question.sanitizeConsultQuestion(long, []);
  assert.ok(cleaned.length <= question.CONSULT_QUESTION_MAX_CHARS);
  assert.ok(!cleaned.endsWith("Wor"), "mitten im Wort gekappt");
  assert.ok(cleaned.endsWith("Wort"), `unerwartetes Ende: ${cleaned}`);
});

test("AL-P14-16: leere und nicht-String-Fragen werden abgelehnt", () => {
  for (const bad of ["", "   ", '""', null, undefined, 42, { question: "x" }]) {
    assert.equal(question.sanitizeConsultQuestion(bad, []), null, `nicht abgelehnt: ${bad}`);
  }
});

test("AL-P14-23: isInCallConsult unterscheidet Consult #0 von der Rueckfrage im Gespraech", () => {
  const answeredAt = "2026-07-31T10:00:05.000Z";
  const call = { answeredAt };
  assert.equal(ops.isInCallConsult(call, { askedAt: "2026-07-31T10:00:00.000Z" }), false);
  assert.equal(ops.isInCallConsult(call, { askedAt: answeredAt }), true);
  assert.equal(ops.isInCallConsult(call, { askedAt: "2026-07-31T10:00:30.000Z" }), true);
  assert.equal(
    ops.isInCallConsult({ answeredAt: null }, { askedAt: "2026-07-31T10:00:30.000Z" }),
    false,
  );
});

const ABGEHOBEN = "2026-07-31T10:00:05.000Z";
const VOR_DEM_ABHEBEN = "2026-07-31T10:00:00.000Z";
const IM_GESPRAECH = "2026-07-31T10:00:30.000Z";

for (const { fall, consults, erwartet } of [
  { fall: "Eine offene Rückfrage aus dem Gespräch ist nach einem Ausfall verwaist", consults: [{ status: "open", askedAt: IM_GESPRAECH }], erwartet: true },
  { fall: "Eine offene Frage vom Klingeln ist nach einem Ausfall nicht verwaist, der Auftraggeber kann sie noch beantworten", consults: [{ status: "open", askedAt: VOR_DEM_ABHEBEN }], erwartet: false },
  { fall: "Eine beantwortete Rückfrage aus dem Gespräch ist nach einem Ausfall nicht verwaist", consults: [{ status: "answered", askedAt: IM_GESPRAECH }], erwartet: false },
  { fall: "Ein Anruf ohne Rückfragen hat nach einem Ausfall keine verwaiste", consults: null, erwartet: false },
])
  test(fall, () => {
    assert.equal(hasOpenInCallConsult({ answeredAt: ABGEHOBEN, consults }), erwartet);
  });
