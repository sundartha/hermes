import { test } from "node:test";
import assert from "node:assert/strict";
import {
  callFailureReason,
  failureReasonBase,
  providerErrorReason,
} from "../../src/begriffe/failure-reason.ts";
import {
  CONVERSATION_FAILED_INVALID_DESTINATION,
  CONVERSATION_FAILED_UNVERIFIED_ORIGINATION,
} from "../fixtures/elevenlabs-conversations.js";

const SIP_FORBIDDEN = 403;
const SIP_NOT_FOUND = 404;
const SIP_BUSY_HERE = 486;
const SIP_DECLINE = 603;
const SIP_SERVER_ERROR = 500;

test("selbstsprechende Status: Status gewinnt vor SIP-Cause (Spec-Beispiel)", () => {
  assert.equal(
    callFailureReason({ status: "no-answer", diagnostics: { sipHangupCause: "487" } }),
    "no-answer",
  );
  assert.equal(callFailureReason({ status: "busy" }), "busy");
  assert.equal(callFailureReason({ status: "canceled" }), "canceled");
});

test("S2-1: derselbe SIP-Code traegt auf dem Lifecycle-Weg (TeXML) und dem EL-Weg dieselbe Schuldklasse", () => {
  for (const sip of [SIP_FORBIDDEN, SIP_NOT_FOUND, SIP_BUSY_HERE, SIP_DECLINE, SIP_SERVER_ERROR]) {
    const lifecycleReason = callFailureReason({
      status: "failed",
      diagnostics: { sipHangupCause: String(sip) },
    });
    const elReason = providerErrorReason({ code: sip, reason: `sip status: ${sip}` });
    assert.equal(
      failureReasonBase(lifecycleReason),
      failureReasonBase(elReason),
      `SIP ${sip}: Lifecycle-Basis (${failureReasonBase(lifecycleReason)}) != EL-Basis (${failureReasonBase(elReason)})`,
    );
  }
});

const HTTP_NOT_FOUND = 404;

const EINGEBETTETE_TESTNUMMER = "+12025550143";

test("REGRESSIONSFANG 27.08.2026: die gemessene 403-Antwort ergibt not-placed:invite-403-D51", () => {
  const { error } = CONVERSATION_FAILED_UNVERIFIED_ORIGINATION.metadata;
  assert.equal(providerErrorReason(error), "not-placed:invite-403-D51");
  const ohneErrorType = Object.fromEntries(
    Object.entries(error).filter(([schluessel]) => schluessel !== "error_type"),
  );
  assert.equal(providerErrorReason(ohneErrorType), "not-placed:invite-403-D51");
});

test("der SIP-404-Bestandsfund ergibt unreachable:invite-404-D11 - eine ANDERE Klasse als der 403-Fall", () => {
  const token404 = providerErrorReason(CONVERSATION_FAILED_INVALID_DESTINATION.metadata.error);
  const token403 = providerErrorReason(CONVERSATION_FAILED_UNVERIFIED_ORIGINATION.metadata.error);
  assert.equal(token404, "unreachable:invite-404-D11");
  assert.notEqual(
    failureReasonBase(token404),
    failureReasonBase(token403),
    "der Tippfehler eines Nutzers (404) und unser Konfigurationsdefekt (403) duerfen NIE dasselbe Basis-Token tragen",
  );
});

test("PII: ein Anbieter-Grundtext mit eingebetteter Rufnummer kommt nicht durch", () => {
  const error = {
    code: HTTP_NOT_FOUND,
    reason: `INVITE failed: sip status: 404: Invalid destination number ${EINGEBETTETE_TESTNUMMER} D11 (SIP 404)`,
  };
  const token = providerErrorReason(error);
  assert.equal(token, "unreachable:invite-404-D11");
  assert.ok(
    !token.includes("2025550143"),
    "die eingebettete Rufnummer darf im Token nicht auftauchen",
  );
  assert.ok(!token.includes("+"), "kein E.164-Praefix im Token");
  assert.match(
    token,
    /^(not-placed|unreachable|result-unknown)(:(start|invite|provider|poll)(-\d{3}|-timeout|-provider(-\d{3})?)?(-D\d{2})?)?$/,
  );
});
