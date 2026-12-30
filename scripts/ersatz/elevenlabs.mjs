import { createHash, timingSafeEqual } from "node:crypto";
import { GESPRAECH_HOECHSTENS_MS } from "./einstellungen.mjs";
import { erzeugeGespraechsmeldung } from "./elevenlabs-meldung.mjs";
import { erzeugeConvaiPfade } from "./elevenlabs-pfade.mjs";
import { antworteJson, HOECHSTENS_EINTRAEGE, HTTP_FEHLER, HTTP_NICHT_GEFUNDEN, HTTP_OK, HTTP_UNGUELTIG, HTTP_ZU_VIELE, jsonVon, musterVon, wartePause, weg } from "./hilfe.mjs";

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
const TON = Buffer.alloc(AUDIO_BYTES, 1);
const ERSTES_TONSTUECK_BYTES = 4096;
const MS_JE_SEKUNDE = 1000;
const USD_JE_SEKUNDE = 0.002;
const STREUUNG_UNTEN = 0.5;
const STREUUNG_SPANNE = 1;
const DAUER_PFAD = "/ersatz/gespraechsdauer";
const ZEILEN = Object.freeze([
  { role: "agent", message: "Guten Tag, hier spricht eine KI im Auftrag. Passt Donnerstag?", time_in_call_secs: 0 },
  { role: "user", message: "Ja, Donnerstag passt.", time_in_call_secs: 1 },
  { role: "agent", message: "Danke, auf Wiederhoeren.", time_in_call_secs: 2 },
]);
const STANDARD_AGENT = "agent_ersatz";
const KEIN_AUDIO = Object.freeze({ has_audio: false, has_user_audio: false, has_response_audio: false, has_auxiliary_audio: false });
const ZUSAMMENFASSUNG = "Der Termin am Donnerstag wurde bestaetigt.";

const pruefsumme = (wert) => createHash("sha256").update(String(wert)).digest();
const variablenSicht = (gespraech, mitVariablen) => (mitVariablen && gespraech.variablen ? { conversation_initiation_client_data: { dynamic_variables: gespraech.variablen } } : {});

const beginnSekunden = (gespraech) => Math.floor(gespraech.beginn / MS_JE_SEKUNDE);
const dauerSekunden = (gespraech) => (gespraech.status === "done" ? Math.max(1, Math.ceil((gespraech.ende - gespraech.beginn) / MS_JE_SEKUNDE)) : 0);
const zeitFelder = (gespraech) => ({ start_time_unix_secs: beginnSekunden(gespraech), call_duration_secs: dauerSekunden(gespraech) });

function listenEintrag([kennung, gespraech], agentId) {
  const fertig = gespraech.status === "done";
  return {
    agent_id: agentId,
    conversation_id: kennung,
    status: gespraech.status,
    ...zeitFelder(gespraech),
    call_successful: fertig ? "success" : "unknown",
    message_count: fertig ? ZEILEN.length : 0,
  };
}

function lesbar(gespraech, { kennung, agentId, mitVariablen }) {
  const kopf = { agent_id: agentId, conversation_id: kennung, ...KEIN_AUDIO };
  const zeiten = zeitFelder(gespraech);
  if (gespraech.status === "done") {
    return {
      ...kopf,
      status: "done",
      transcript: ZEILEN,
      analysis: { call_successful: "success", transcript_summary: ZUSAMMENFASSUNG },
      metadata: { ...zeiten, cost_fiat: zeiten.call_duration_secs * USD_JE_SEKUNDE, error: null },
      ...variablenSicht(gespraech, mitVariablen),
    };
  }
  return { ...kopf, status: "in-progress", transcript: [], analysis: null, metadata: { ...zeiten, cost_fiat: null }, ...variablenSicht(gespraech, mitVariablen) };
}

function erzeugeDauern(werte) {
  const gemeldet = new Map();
  const gilt = (eintrag) => eintrag !== undefined && Date.now() < eintrag.bis;
  const raeume = () => {
    for (const [nummer, eintrag] of gemeldet) if (!gilt(eintrag)) gemeldet.delete(nummer);
  };
  return {
    merke(nummer, dauerMs) {
      if (!gemeldet.has(nummer) && gemeldet.size >= HOECHSTENS_EINTRAEGE) raeume();
      if (!gemeldet.has(nummer) && gemeldet.size >= HOECHSTENS_EINTRAEGE) return false;
      gemeldet.set(nummer, { dauerMs, bis: Date.now() + BEHALTEN_MS });
      return true;
    },
    verbrauche(nummer) {
      const eintrag = gemeldet.get(nummer);
      gemeldet.delete(nummer);
      return gilt(eintrag) ? eintrag.dauerMs : Math.round(werte.gespraechMs * (STREUUNG_UNTEN + Math.random() * STREUUNG_SPANNE));
    },
  };
}

function meldeDauer(dauern, roh, antwort) {
  const { nummer, dauerMs } = jsonVon(roh);
  const gueltig = typeof nummer === "string" && nummer !== "" && Number.isInteger(dauerMs) && dauerMs >= 1 && dauerMs <= GESPRAECH_HOECHSTENS_MS;
  if (!gueltig) return antworteJson(antwort, HTTP_UNGUELTIG, { fehler: "nummer oder dauerMs ungueltig" });
  if (!dauern.merke(nummer, dauerMs)) return antworteJson(antwort, HTTP_ZU_VIELE, { fehler: "Ersatz: zu viele Gespraechsdauern" });
  return antworteJson(antwort, HTTP_OK, {});
}

export function erzeugeElevenlabs(umgebung, { werte, nummernabfragen }) {
  const gespraeche = new Map();
  const agentId = umgebung.ELEVENLABS_AGENT_ID || STANDARD_AGENT;
  const dauern = erzeugeDauern(werte);
  const meldeGespraech = erzeugeGespraechsmeldung(umgebung);
  const starteGespraech = (kennung) => {
    if (gespraeche.get(kennung)?.status === "done") return;
    gespraeche.set(kennung, { status: "in-progress", beginn: Date.now() });
  };
  const beende = (kennung) => {
    const gespraech = gespraeche.get(kennung);
    if (!gespraech || gespraech.status === "done") return;
    Object.assign(gespraech, { status: "done", ende: Date.now() });
    setTimeout(() => gespraeche.delete(kennung), BEHALTEN_MS).unref();
    meldeGespraech(lesbar(gespraech, { kennung, agentId, mitVariablen: true }));
  };
  const setzeVariablen = (kennung, variablen) => {
    const gespraech = gespraeche.get(kennung);
    if (gespraech && variablen && typeof variablen === "object") Object.assign(gespraech, { variablen });
  };
  const verwirf = (kennung) => gespraeche.delete(kennung);
  const tts = async (antwort, restMs) => {
    antwort.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    antwort.write(TON.subarray(0, ERSTES_TONSTUECK_BYTES));
    await wartePause(restMs);
    if (!antwort.destroyed) antwort.end(TON.subarray(ERSTES_TONSTUECK_BYTES));
  };
  const liesGespraech = (pfad, antwort, anfrage) => {
    const schluessel = anfrage.headers["xi-api-key"];
    const mitVariablen = Boolean(umgebung.ERSATZ_ZUGANG) && Boolean(schluessel) && timingSafeEqual(pruefsumme(schluessel), pruefsumme(umgebung.ERSATZ_ZUGANG));
    const kennung = pfad.slice(KONVERSATION_VORSATZ.length);
    const gespraech = gespraeche.get(kennung);
    if (!gespraech) return antworteJson(antwort, HTTP_NICHT_GEFUNDEN, { detail: "unbekanntes Gespraech" });
    if (gespraech.status === "done") gespraech.gelesen?.();
    return antworteJson(antwort, HTTP_OK, lesbar(gespraech, { kennung, agentId, mitVariablen }));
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
  let beauftrage;
  const convai = erzeugeConvaiPfade(nummernabfragen, (auftrag) => beauftrage(auftrag));
  const beender = [];
  const liste = (abfrage, antwort) => {
    const seit = Number(abfrage.get("call_start_after_unix")) || 0;
    const groesse = Math.max(Number(abfrage.get("page_size")) || STANDARD_SEITE, 1);
    const passend = [...gespraeche].filter(([, gespraech]) => gespraech.beginn / MS_JE_SEKUNDE >= seit).reverse();
    const conversations = passend.slice(0, groesse).map((eintrag) => listenEintrag(eintrag, agentId));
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
    beginntSofort: (pfad) => pfad.startsWith(TTS_VORSATZ),
    dauerFuerGespraech: dauern.verbrauche,
    fehler: (antwort) => antworteJson(antwort, HTTP_FEHLER, { detail: { status: "ersatz_fehler", message: "Ersatz: erfundener Fehler" } }),
    starteGespraech,
    warteAufLesung,
    setzeVariablen,
    beende,
    verwirf,
    beiBeendigung: (folge) => beender.push(folge),
    beiAuftrag: (folge) => (beauftrage = folge),
    zugang: (methode, pfad) => {
      if (pfad === DAUER_PFAD) return "bearer";
      return methode !== "GET" && pfad.startsWith(CONVAI_VORSATZ) ? "xi-api-key" : null;
    },
    wege: [weg("POST", DAUER_PFAD), weg("POST", TTS_VORLAGE), weg("GET", KONVERSATION_VORLAGE), weg("DELETE", KONVERSATION_VORLAGE), weg("GET", KONVERSATIONEN_PFAD), ...convai.wege],
    behandle(aufruf) {
      const { methode, pfad, abfrage, antwort } = aufruf;
      if (pfad === DAUER_PFAD) return meldeDauer(dauern, aufruf.roh, antwort);
      if (pfad.startsWith(TTS_VORSATZ)) return tts(antwort, aufruf.restMs);
      if (pfad === KONVERSATIONEN_PFAD) return liste(abfrage, antwort);
      if (!gespraechsPfad(methode, pfad)) return convai.behandle(aufruf);
      return methode === "DELETE" ? loesche(pfad, antwort) : liesGespraech(pfad, antwort, aufruf.anfrage);
    },
  };
}
