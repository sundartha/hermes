import { randomUUID } from "node:crypto";

import { antworteJson, HTTP_NICHT_VERARBEITBAR, HTTP_OK } from "./hilfe.mjs";

const RUECKRUF_ADRESSE = "http://ersatz/voice/vorspann";
const KOSTENMELDUNG = "call.cost";
const BEIN = "callee";

export function leitungsangaben({ leitung }, typ) {
  if (!leitung) return {};
  const { verbindung, von, an } = leitung;
  return typ === KOSTENMELDUNG ? { connection_id: verbindung } : { connection_id: verbindung, from: von, to: an };
}

export function erzeugeElevenlabsWaehlt({ verbindung, elevenlabs, nimmAuf, sendeEreignis, hebeAb, fuehreGespraech }) {
  async function spieleDurch(anruf, variablen) {
    const abgebrochen = () => anruf.aufgelegt.size > 0;
    await sendeEreignis(anruf, { bein: BEIN, typ: "call.initiated" });
    if (abgebrochen()) return;
    elevenlabs.starteGespraech(anruf.konversation);
    elevenlabs.setzeVariablen(anruf.konversation, variablen);
    await hebeAb(anruf, BEIN);
    if (abgebrochen()) return;
    fuehreGespraech(anruf, variablen?.tenant_token);
  }

  return function beauftrage({ von, koerper, antwort }) {
    const an = koerper.to_number;
    if (typeof an !== "string" || !an) return antworteJson(antwort, HTTP_NICHT_VERARBEITBAR, { detail: [{ loc: ["body", "to_number"], msg: "Field required", type: "missing" }] });
    const callId = randomUUID();
    const anruf = nimmAuf({
      callId,
      koerper: { from: von, to: an, webhook_url: RUECKRUF_ADRESSE },
      leitung: { verbindung, von, an },
      ablauf: (neuer) => spieleDurch(neuer, koerper.conversation_initiation_client_data?.dynamic_variables),
    });
    return antworteJson(antwort, HTTP_OK, { success: true, message: "Call initiated", conversation_id: anruf.konversation, sip_call_id: `sip_${callId}` });
  };
}
