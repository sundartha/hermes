import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { starteAttrappe } from "../anrufe/attrappen-server.js";
import { ELEVENLABS_AUFLEGEN_SCHLUESSEL } from "./erfundene-geheimnisse.js";

const HTTP_OK = 200;
const HTTP_NICHT_GEFUNDEN = 404;
const GESPRAECH_PFAD = "/v1/convai/conversations/";
const DAUER_S = 30;
const ABFRAGE_LAUFENDER_ANRUFE_ERST_NACH_DEM_TEST_MS = 600_000;

const ERGEBNIS_SOFORT_LESEN_MS = 1;

const gespraechVon = (callId) => `conv_${callId}`;

export function mitGespraech(anruf) {
  const eingehend = anruf.direction === "inbound";
  return {
    ...anruf,
    provider: "telnyx",
    costProfile: eingehend ? KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI : KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    elevenlabsConversationId: gespraechVon(anruf.id),
    ...(eingehend ? {} : { bridgedAt: anruf.answeredAt }),
  };
}

const fertigesGespraech = ({ id, direction, transcript }) => ({
  conversation_id: gespraechVon(id),
  status: "done",
  transcript: transcript.map(({ role, text }) => ({ role: role === "agent" ? "agent" : "user", message: text })),
  analysis: null,
  metadata: { call_duration_secs: DAUER_S, phone_call: { direction, call_id: `sip_${id}` } },
});

export async function starteFertigeGespraeche(anrufe = []) {
  const gespraeche = new Map();
  const nimmAuf = (anruf) => gespraeche.set(gespraechVon(anruf.id), fertigesGespraech(anruf));
  anrufe.forEach(nimmAuf);
  const attrappe = await starteAttrappe((anfrage, antwort) => {
    anfrage.resume();
    anfrage.on("end", () => {
      const [pfad] = anfrage.url.split("?");
      const gespraech = gespraeche.get(pfad.slice(GESPRAECH_PFAD.length));
      antwort.writeHead(gespraech ? HTTP_OK : HTTP_NICHT_GEFUNDEN, { "content-type": "application/json" });
      antwort.end(JSON.stringify(gespraech ?? {}));
    });
  });
  return {
    close: attrappe.close,
    nimmAuf,
    env: {
      ELEVENLABS_API_KEY: ELEVENLABS_AUFLEGEN_SCHLUESSEL,
      ELEVENLABS_API_BASE: attrappe.url,
      ELEVENLABS_RESULT_POLL_MS: String(ABFRAGE_LAUFENDER_ANRUFE_ERST_NACH_DEM_TEST_MS),
      ERGEBNIS_WARTEZEIT_MS: String(ERGEBNIS_SOFORT_LESEN_MS),
      FRISTEN_TAKT_MS: "50",
    },
  };
}

export async function nimmAnrufMitGespraechAn({ store, gespraeche, angaben, transcript }) {
  const call = store.createCall({ ...angaben, provider: "telnyx" });
  Object.assign(call, mitGespraech({ ...call, answeredAt: call.startedAt }));
  gespraeche.nimmAuf({ ...call, transcript });
  await store.persistCall(call.id);
  for (const { role, text } of transcript) await store.addTranscript(call.id, role, text);
  return call;
}
