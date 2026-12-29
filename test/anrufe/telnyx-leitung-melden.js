import { randomUUID } from "node:crypto";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { nowSeconds } from "../helpers.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { NEUER_WEG } from "./elevenlabs-waehlt-hermes.js";

export const EIGENE_VERBINDUNG = NEUER_WEG.TELNYX_SIP_TRUNK_CONNECTION_ID;

export const NACH_GESPRAECH_AUFGELEGT = { hangup_cause: "normal_clearing", hangup_source: "callee", sip_hangup_cause: "200" };
export const BESETZT = { hangup_cause: "user_busy", hangup_source: "callee", sip_hangup_cause: "486" };

export function leitungsmeldung(signer, { typ, leitung, von, an, um = isoVor(0), verbindung = EIGENE_VERBINDUNG, ursache = {} }) {
  const payload = { call_control_id: leitung, connection_id: verbindung, call_leg_id: `leg_${leitung}`, call_session_id: `sitzung_${leitung}`, from: von, to: an, ...ursache };
  const body = JSON.stringify({ data: { record_type: "event", id: randomUUID(), event_type: typ, occurred_at: um, payload } });
  const zeit = String(nowSeconds());
  return {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": signer.sign(zeit, body) },
    body,
  };
}

export async function stelleMeldungZu(srv, meldung) {
  const { status } = await abrufMitFrist(`${srv.localUrl}/voice/vorspann`, meldung);
  await srv.hintergrund?.abwarten();
  return status;
}
