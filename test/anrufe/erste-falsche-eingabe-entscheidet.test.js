import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { seedCall } from "../helpers.js";
import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, ZIEL, anrufeVon, aufbau, mitServer, rufe } from "../helpers/ausgehende-sperren.js";

const HTTP_NOT_FOUND = 404;
const NULL_NACH_DER_VORWAHL = "+4901511234567";

const ANRUFSTART_ALLES_FALSCH = {
  to: NULL_NACH_DER_VORWAHL,
  objective: undefined,
  opening_sentence: "Wer ist am Apparat?",
  language: "x9",
};

const ANRUFSTART_STUFEN = [
  { behebt: {}, status: HTTP_BAD_REQUEST, body: { error: "to_and_objective_required" } },
  { behebt: { objective: "Termin" }, status: HTTP_BAD_REQUEST, body: { error: "invalid_opening_sentence" } },
  { behebt: { opening_sentence: "Es geht um Folgendes: Termin." }, status: HTTP_BAD_REQUEST, body: { error: "invalid_e164" } },
  { behebt: { to: ZIEL }, status: HTTP_BAD_REQUEST, body: { error: "invalid_language", code: "invalid_language" } },
  { behebt: { language: "de" }, status: HTTP_BAD_REQUEST, body: { error: "klammer_im_sprechtext", reason: "klammer_im_sprechtext" } },
];

test("POST /api/calls: sind mehrere Eingaben falsch, nennt die Antwort immer die erste der festen Reihenfolge, und alle kommen vor den Sperren des Kontos", async () => {
  const seed = aufbau([
    { name: "klammer", tenant: { kycLevel: "otp", ownerName: "Alice [Beispiel]" } },
    { name: "sauber", tenant: { kycLevel: "otp" } },
  ]);
  await mitServer({ seed }, async (srv) => {
    let koerper = ANRUFSTART_ALLES_FALSCH;
    for (const { behebt, status, body } of ANRUFSTART_STUFEN) {
      koerper = { ...koerper, ...behebt };
      assert.deepEqual(await rufe(srv, "klammer", koerper), { status, body }, `${body.error} kommt vor allen folgenden Prüfungen`);
    }
    assert.deepEqual(
      await rufe(srv, "sauber", koerper),
      { status: HTTP_FORBIDDEN, body: { error: "kyc", reason: "kyc" } },
      "erst wenn jede Eingabe stimmt, entscheidet die Sperre des Kontos",
    );
    assert.deepEqual([...(await anrufeVon(srv, "klammer")), ...(await anrufeVon(srv, "sauber"))], [], "keine Ablehnung legt einen Anruf an");
  });
});

const ANTWORT_ALLES_FALSCH = { event_id: 7, status: "fertig", answers: [] };

const ANTWORT_STUFEN = [
  { name: "ohne", anruf: "call_unbekannt", behebt: {}, status: HTTP_NOT_FOUND, error: "not_found" },
  { name: "ohne", anruf: "call_ohne", behebt: {}, status: HTTP_FORBIDDEN, error: "consult_not_enabled" },
  { name: "mit", anruf: "call_mit", behebt: {}, status: HTTP_BAD_REQUEST, error: "invalid_event_id" },
  { name: "mit", anruf: "call_mit", behebt: { event_id: "c0" }, status: HTTP_BAD_REQUEST, error: "invalid_status" },
  { name: "mit", anruf: "call_mit", behebt: { status: "final" }, status: HTTP_BAD_REQUEST, error: "answers_required" },
];

test("POST /api/calls/:id/consult/answer: sind mehrere Angaben falsch, entscheiden Anruf, Freigabe, event_id, status und answers in dieser Reihenfolge", async () => {
  const seed = aufbau([{ name: "ohne" }, { name: "mit" }], {
    profile: { mit: { allowConsult: true } },
    calls: ["ohne", "mit"].map((name) => seedCall({ id: `call_${name}`, tenantId: `t-${name}`, status: "active" })),
  });
  await mitServer({ seed, env: { CONSULT_ENABLED: "true", ASSISTANT_CONTEXT_ENABLED: "true" } }, async (srv) => {
    let koerper = ANTWORT_ALLES_FALSCH;
    for (const { name, anruf, behebt, status, error } of ANTWORT_STUFEN) {
      koerper = { ...koerper, ...behebt };
      const res = await abrufMitFrist(`${srv.localUrl}/api/calls/${anruf}/consult/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Internal-Identity": `sub-${name}` },
        body: JSON.stringify(koerper),
      });
      assert.deepEqual({ status: res.status, body: await res.json() }, { status, body: { error } }, `${error} kommt vor allen folgenden Prüfungen`);
    }
  });
});
