import { createHash, timingSafeEqual } from "node:crypto";
import { erzeugeConvaiPfade } from "./elevenlabs-pfade.mjs";
import { antworteJson, HTTP_FEHLER, HTTP_NICHT_GEFUNDEN, HTTP_OK, musterVon, weg } from "./hilfe.mjs";

const TTS_VORSATZ = "/v1/text-to-speech/";
const CONVAI_VORSATZ = "/v1/convai/";
const KONVERSATION_VORSATZ = "/v1/convai/conversations/";
const TTS_VORLAGE = "/v1/text-to-speech/{voice_id}/stream";
const KONVERSATION_VORLAGE = "/v1/convai/conversations/{conversation_id}";
const KONVERSATION_MUSTER = musterVon(KONVERSATION_VORLAGE);
const KONVERSATIONEN_PFAD = "/v1/convai/conversations";
const STANDARD_SEITE = 30;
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

const pruefsumme = (wert) => createHash("sha256").update(String(wert)).digest();
const variablenSicht = (gespraech, mitVariablen) => (mitVariablen && gespraech.variablen ? { conversation_initiation_client_data: { dynamic_variables: gespraech.variablen } } : {});

function lesbar(gespraech, kennung, mitVariablen) {
  if (gespraech.status === "done") {
    const sekunden = Math.max(1, Math.ceil((gespraech.ende - gespraech.beginn) / MS_JE_SEKUNDE));
    return {
      conversation_id: kennung,
      status: "done",
      transcript: ZEILEN,
      analysis: { call_successful: "success", transcript_summary: ZUSAMMENFASSUNG },
      metadata: { call_duration_secs: sekunden, error: null },
      ...variablenSicht(gespraech, mitVariablen),
    };
  }
  return { conversation_id: kennung, status: "in-progress", transcript: [], analysis: null, metadata: { call_duration_secs: 0 }, ...variablenSicht(gespraech, mitVariablen) };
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
  const setzeVariablen = (kennung, variablen) => {
    const gespraech = gespraeche.get(kennung);
    if (gespraech && variablen && typeof variablen === "object") Object.assign(gespraech, { variablen });
  };
  const verwirf = (kennung) => gespraeche.delete(kennung);
  const tts = (antwort) => {
    antwort.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    antwort.end(Buffer.alloc(AUDIO_BYTES, 1));
  };
  const liesGespraech = (pfad, antwort, anfrage) => {
    const schluessel = anfrage.headers["xi-api-key"];
    const mitVariablen = Boolean(umgebung.ERSATZ_ZUGANG) && Boolean(schluessel) && timingSafeEqual(pruefsumme(schluessel), pruefsumme(umgebung.ERSATZ_ZUGANG));
    const kennung = pfad.slice(KONVERSATION_VORSATZ.length);
    const gespraech = gespraeche.get(kennung);
    if (!gespraech) return antworteJson(antwort, HTTP_NICHT_GEFUNDEN, { detail: "unbekanntes Gespraech" });
    if (gespraech.status === "done") gespraech.gelesen?.();
    return antworteJson(antwort, HTTP_OK, lesbar(gespraech, kennung, mitVariablen));
  };
  const warteAufLesung = (kennung, hoechstensMs) => {
    const gespraech = gespraeche.get(kennung);
    if (!gespraech || gespraech.status !== "done" || gespraech.wurdeGelesen) return Promise.resolve();
    return new Promise((fertig) => {
      const timer = setTimeout(fertig, hoechstensMs);
      gespraech.gelesen = () => {
        clearTimeout(timer);
        Object.assign(gespraech, { wurdeGelesen: true });
        fertig();
      };
    });
  };
  const convai = erzeugeConvaiPfade();
  const beender = [];
  const liste = (abfrage, antwort) => {
    const seit = Number(abfrage.get("call_start_after_unix")) || 0;
    const groesse = Math.max(Number(abfrage.get("page_size")) || STANDARD_SEITE, 1);
    const passend = [...gespraeche].filter(([, gespraech]) => gespraech.beginn / MS_JE_SEKUNDE >= seit).reverse();
    const conversations = passend.slice(0, groesse).map(([kennung, gespraech]) => ({ conversation_id: kennung, status: gespraech.status }));
    return antworteJson(antwort, HTTP_OK, { conversations, has_more: passend.length > groesse });
  };
  const loesche = (pfad, antwort) => {
    const kennung = pfad.slice(KONVERSATION_VORSATZ.length);
    if (!gespraeche.has(kennung)) return antworteJson(antwort, HTTP_NICHT_GEFUNDEN, { detail: "unbekanntes Gespraech" });
    const lief = gespraeche.get(kennung).status !== "done";
    beende(kennung);
    if (lief) for (const folge of beender) folge(kennung);
    return antworteJson(antwort, HTTP_OK, {});
  };
  const gespraechsPfad = (methode, pfad) => KONVERSATION_MUSTER.test(pfad) && (methode === "GET" || methode === "DELETE");
  return {
    name: "elevenlabs",
    dauerMs,
    dauerFuerGespraech: () => Math.round(dauerMs * (STREUUNG_UNTEN + Math.random() * STREUUNG_SPANNE)),
    fehler: (antwort) => antworteJson(antwort, HTTP_FEHLER, { detail: { status: "ersatz_fehler", message: "Ersatz: erfundener Fehler" } }),
    starteGespraech,
    warteAufLesung,
    setzeVariablen,
    beende,
    verwirf,
    beiBeendigung: (folge) => beender.push(folge),
    zugang: (methode, pfad) => (methode !== "GET" && pfad.startsWith(CONVAI_VORSATZ) ? "xi-api-key" : null),
    wege: [weg("POST", TTS_VORLAGE), weg("GET", KONVERSATION_VORLAGE), weg("DELETE", KONVERSATION_VORLAGE), weg("GET", KONVERSATIONEN_PFAD), ...convai.wege],
    behandle(aufruf) {
      const { methode, pfad, abfrage, antwort } = aufruf;
      if (pfad.startsWith(TTS_VORSATZ)) return tts(antwort);
      if (pfad === KONVERSATIONEN_PFAD) return liste(abfrage, antwort);
      if (!gespraechsPfad(methode, pfad)) return convai.behandle(aufruf);
      return methode === "DELETE" ? loesche(pfad, antwort) : liesGespraech(pfad, antwort, aufruf.anfrage);
    },
  };
}
