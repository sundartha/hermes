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
    format:
      "The destination number is not a valid phone number in international format. " +
      "Emergency numbers and short codes cannot be called in any notation, so do not retry " +
      "them. No call was placed.",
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
    keine_tenant_nummer:
      "Your Hermes account has no active phone number to call from. No call was placed. " +
      "Please check your number in the Hermes dashboard.",
    herkunft:
      "Your Hermes number cannot be used to call this destination country. No call was placed.",
    minutes:
      "The call minutes included in your plan are used up. No call was placed. For more " +
      "minutes right away, upgrade your plan under “Your subscription” in the Hermes dashboard.",
    kein_preis: "Hermes cannot call this number. No call was placed.",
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
