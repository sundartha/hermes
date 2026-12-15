export const MCP_DENIAL_TEXTS = Object.freeze({
  en: Object.freeze({
    frozen:
      "Outbound calls are temporarily paused by the Hermes operator. No call was placed. " +
      "Please try again later.",
    tenant_unbekannt:
      "This sign-in is not linked to a Hermes account that may place calls. No call was " +
      "placed. Please sign in with your Hermes account.",
    kyc:
      "Outbound calls require a verified identity for your Hermes account. No call was " +
      "placed. Please complete the verification in the Hermes dashboard.",
    klammer_im_sprechtext:
      "The name on this Hermes account contains square brackets, which cannot be spoken " +
      "(klammer_im_sprechtext). No call was started. Please change the name in the Hermes " +
      "dashboard.",
    keine_identitaet:
      "Your Hermes account has no registered name for the call disclosure. No call was " +
      "placed. Please add your name in the Hermes dashboard.",
    denylist:
      "This number cannot be called (emergency, premium-rate or service number). No call " +
      "was placed.",
    format: "The destination number is not in a valid international format. No call was placed.",
    land: "Calls to this country are not enabled for your Hermes account. No call was placed.",
    stundenlimit:
      "The hourly limit for outbound calls has been reached. No call was placed. Please " +
      "try again later.",
    ziel_limit:
      "The repeat limit for this destination has been reached. No call was placed. Please " +
      "try again later.",
    abo:
      "Outbound calls are not enabled for your Hermes account. No call was placed. Please " +
      "check your account status in the Hermes dashboard.",
    allowlist:
      "Outbound calls are not enabled for your Hermes account. No call was placed. Please " +
      "check your account status in the Hermes dashboard.",
    billing_hold:
      "Outbound calls are on hold because of an open payment issue. No call was placed. " +
      "Please check your payment details in the Hermes dashboard.",
    keine_tenant_nummer:
      "Your Hermes account has no active phone number to call from. No call was placed. " +
      "Please check your number in the Hermes dashboard.",
    herkunft:
      "Your Hermes number cannot be used to call this destination country. No call was placed.",
    budget_tenant:
      "Outbound calls are blocked by this account's cost limit. No call was placed. Details " +
      "are shown in the Hermes dashboard.",
    reserve_erschoepft:
      "Outbound calls are blocked by this account's cost limit. No call was placed. Details " +
      "are shown in the Hermes dashboard.",
    reserve_ueber_rest:
      "This call does not fit into the remaining monthly cost limit. No call was placed. " +
      "Details are shown in the Hermes dashboard.",
    minutes:
      "The call minutes included for the current billing period are used up. No call was " +
      "placed. More minutes become available when the next billing period starts.",
    reserve_error: "The call could not be prepared. No call was placed. Please try again.",
    ausgelastet:
      "Hermes is at capacity right now. No call was placed. Please try again in a few minutes.",
    gleichzeitig_limit:
      "This Hermes account already has as many calls running at once as allowed. No call was " +
      "placed. Please wait until a running call ends.",
    gate_error:
      "The safety check could not be completed right now. No call was placed. Please try " +
      "again later.",
  }),
});
