export const UNKLARE_STARTMELDUNGEN = Object.freeze({
  nichtBestaetigt:
    "Timed out while starting the call - the call may already be running. Do NOT call place_call again blindly: check list_calls or get_call_status instead to see the current state.",
  serverfehler: "The call could not be started. Please check the status with list_calls before calling again.",
  verbindungWeg: "The phone agent is currently unavailable. Please try again later.",
  unvollstaendig: "The phone agent returned an incomplete response. Please try again later.",
  ungueltig: "The phone agent did not return a valid response. Please try again later.",
});
