import { antworteJson, HTTP_FEHLER, HTTP_NICHT_GEFUNDEN, HTTP_OK } from "./hilfe.mjs";

const TTS_VORSATZ = "/v1/text-to-speech/";
const KONVERSATION_VORSATZ = "/v1/convai/conversations/";
const TTS_MUSTER = /^\/v1\/text-to-speech\/[^/]+\/stream$/;
const KONVERSATION_MUSTER = /^\/v1\/convai\/conversations\/[^/]+$/;
const BEHALTEN_MS = 600_000;
const AUDIO_BYTES = 200_000;
const STANDARD_GESPRAECH_MS = 50_000;
const MS_JE_SEKUNDE = 1000;
const STREUUNG_UNTEN = 0.5;
const STREUUNG_SPANNE = 1;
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
  const starteGespraech = (kennung) => {
    if (gespraeche.get(kennung)?.status === "done") return;
    gespraeche.set(kennung, { status: "in-progress", beginn: Date.now() });
  };
  const beende = (kennung) => {
    const gespraech = gespraeche.get(kennung);
    if (!gespraech || gespraech.status === "done") return;
    Object.assign(gespraech, { status: "done", ende: Date.now() });
    setTimeout(() => gespraeche.delete(kennung), BEHALTEN_MS).unref();
  };
  const verwirf = (kennung) => gespraeche.delete(kennung);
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
    dauerFuerGespraech: () => Math.round(dauerMs * (STREUUNG_UNTEN + Math.random() * STREUUNG_SPANNE)),
    fehler: (antwort) => antworteJson(antwort, HTTP_FEHLER, { detail: { status: "ersatz_fehler", message: "Ersatz: erfundener Fehler" } }),
    starteGespraech,
    beende,
    verwirf,
    passt: (methode, pfad) =>
      (methode === "POST" && TTS_MUSTER.test(pfad)) || (methode === "GET" && KONVERSATION_MUSTER.test(pfad)),
    behandle: ({ pfad, antwort }) => (pfad.startsWith(TTS_VORSATZ) ? tts(antwort) : liesGespraech(pfad, antwort)),
  };
}
