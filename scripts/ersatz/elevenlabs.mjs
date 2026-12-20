import { antworteJson, HTTP_NICHT_GEFUNDEN, HTTP_OK } from "./hilfe.mjs";

const TTS_VORSATZ = "/v1/text-to-speech/";
const KONVERSATION_VORSATZ = "/v1/convai/conversations/";
const AUDIO_BYTES = 200_000;
const STANDARD_GESPRAECH_MS = 50_000;
const MS_JE_SEKUNDE = 1000;
const ZEILEN = Object.freeze([
  { role: "agent", message: "Guten Tag, hier spricht eine KI im Auftrag. Passt Donnerstag?" },
  { role: "user", message: "Ja, Donnerstag passt." },
  { role: "agent", message: "Danke, auf Wiederhoeren." },
]);
const ZUSAMMENFASSUNG = "Der Termin am Donnerstag wurde bestaetigt.";

function lesbar(gespraech, kennung) {
  if (gespraech.status === "done") {
    const sekunden = Math.max(1, Math.ceil((gespraech.ende - gespraech.beginn) / MS_JE_SEKUNDE));
    return {
      conversation_id: kennung,
      status: "done",
      transcript: ZEILEN,
      analysis: { call_successful: "success", transcript_summary: ZUSAMMENFASSUNG },
      metadata: { call_duration_secs: sekunden, error: null },
    };
  }
  return { conversation_id: kennung, status: "in-progress", transcript: [], analysis: null, metadata: { call_duration_secs: 0 } };
}

export function erzeugeElevenlabs(umgebung) {
  const gespraeche = new Map();
  const dauerMs = Number(umgebung.ERSATZ_GESPRAECH_MS ?? STANDARD_GESPRAECH_MS);
  const starteGespraech = (kennung) => gespraeche.set(kennung, { status: "in-progress", beginn: Date.now() });
  const beende = (kennung) => {
    const gespraech = gespraeche.get(kennung);
    if (gespraech && gespraech.status !== "done") Object.assign(gespraech, { status: "done", ende: Date.now() });
  };
  const tts = (antwort) => {
    antwort.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    antwort.end(Buffer.alloc(AUDIO_BYTES, 1));
  };
  const liesGespraech = (pfad, antwort) => {
    const kennung = pfad.slice(KONVERSATION_VORSATZ.length);
    const gespraech = gespraeche.get(kennung);
    if (!gespraech) return antworteJson(antwort, HTTP_NICHT_GEFUNDEN, { detail: "unbekanntes Gespraech" });
    return antworteJson(antwort, HTTP_OK, lesbar(gespraech, kennung));
  };
  return {
    name: "elevenlabs",
    dauerMs,
    starteGespraech,
    beende,
    passt: (methode, pfad) =>
      (methode === "POST" && pfad.startsWith(TTS_VORSATZ) && pfad.endsWith("/stream")) ||
      (methode === "GET" && pfad.startsWith(KONVERSATION_VORSATZ) && pfad.length > KONVERSATION_VORSATZ.length),
    behandle: ({ pfad, antwort }) => (pfad.startsWith(TTS_VORSATZ) ? tts(antwort) : liesGespraech(pfad, antwort)),
  };
}
