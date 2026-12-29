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
  async function spieleDurch(anruf, mandantenToken) {
    const abgebrochen = () => anruf.aufgelegt.size > 0;
    await sendeEreignis(anruf, { bein: BEIN, typ: "call.initiated" });
    if (abgebrochen()) return;
    await hebeAb(anruf, BEIN);
    if (abgebrochen()) return;
    fuehreGespraech(anruf, mandantenToken);
  }

  return function beauftrage({ von, koerper, antwort }) {
    const an = koerper.to_number;
    if (typeof an !== "string" || !an) return antworteJson(antwort, HTTP_NICHT_VERARBEITBAR, { detail: [{ loc: ["body", "to_number"], msg: "Field required", type: "missing" }] });
    const variablen = koerper.conversation_initiation_client_data?.dynamic_variables;
    const callId = randomUUID();
    const anruf = nimmAuf({
      callId,
      koerper: { from: von, to: an, webhook_url: RUECKRUF_ADRESSE },
      leitung: { verbindung, von, an },
      ablauf: (neuer) => spieleDurch(neuer, variablen?.tenant_token),
    });
    elevenlabs.starteGespraech(anruf.konversation);
    elevenlabs.setzeVariablen(anruf.konversation, variablen);
    return antworteJson(antwort, HTTP_OK, { success: true, message: "Call initiated", conversation_id: anruf.konversation, sip_call_id: `sip_${callId}` });
  };
}
