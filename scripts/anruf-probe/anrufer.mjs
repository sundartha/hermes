import { env } from "node:process";

import { EL_ABORT_PROVIDER_TIMEOUT_MS, EL_TERMINATION_RESULT_ATTEMPTS } from "../../src/elevenlabs/outbound.js";
import { VORSPANN_WAHL_GRUND } from "../../src/elevenlabs/vorspann-pruefung.ts";
import { STIMMEN_FRIST_MS } from "../../src/elevenlabs/wirksame-stimme.ts";
import { ELEVENLABS_RESULT_POLL_STANDARD_MS } from "../../src/konfiguration/rohwerte-voice.ts";
import { MCP_TEXTS } from "../../src/i18n/mcp-texts.ts";
import { RUECKFALL_SPRACHE } from "../../src/i18n/sprache.ts";
import { STIMMEN_ANZAHL_META_KEY } from "../../src/ui/widgets/gemeinsam/woerterbuch.ts";
import { DAUER_GRENZE_S } from "./urteil.mjs";
import { vorabBauen } from "./vorab.mjs";
import { ABSTAND_MS, normalisiert } from "./wiederholung.mjs";

const ABFRAGE_FRIST_MS = 10_000;
const TAKT_MS = 2000;
const MS_JE_SEKUNDE = 1000;
const SEKUNDEN_JE_MINUTE = 60;
const ROUTE_AUFRUFE_JE_MINUTE = 30;
const ROUTE_PUFFER_MS = 100;
export const ROUTEN_ABSTAND_MS = (SEKUNDEN_JE_MINUTE * MS_JE_SEKUNDE) / ROUTE_AUFRUFE_JE_MINUTE + ROUTE_PUFFER_MS;
const ENDSTATUS = Object.freeze(["completed", "failed", "cancelled", "no_answer", "busy"]);
const MIT_TEXT = /[\p{L}\p{N}]/u;
const WORTGRENZE = /\P{L}+/u;
const MIN_FREMDWOERTER = 2;
const woerter = (liste) => new Set(liste.split(" "));
const ENGLISCH = woerter(
  "yes of course how can i help you your the are what hello thank thanks please with today would like speaking " +
    "this good morning goodbye welcome my we",
);
const FREMDSPRACHEN = Object.freeze([
  woerter(
    "ich du sie er wir ihr ja nein und oder aber der die das den dem ein eine ist sind bin nicht kein gern gerne " +
      "hallo danke bitte wie was wo kann helfen mit für von zu auf bei mir dir ihnen es auch gut guten tag schön " +
      "genau natürlich klar hier herr frau tschüss",
  ),
  woerter(
    "sí señor señora hola gracias por favor cómo puedo ayudar ayudarle ayudarte usted buenos buenas días tardes " +
      "qué que está estoy soy adiós claro bien",
  ),
  woerter(
    "oui non bonjour bonsoir merci comment puis je vous aider monsieur madame bien sûr est votre avec plaisir " +
      "revoir très suis pour",
  ),
]);
const PROBEN_LAENGEN_IM_PUFFER = 2;
const WIEDERHOLUNG_PUFFER_MS = PROBEN_LAENGEN_IM_PUFFER * DAUER_GRENZE_S * MS_JE_SEKUNDE;
const WIEDERHOLUNG_BIS_MS = ABSTAND_MS + WIEDERHOLUNG_PUFFER_MS;
const SPRACHE = RUECKFALL_SPRACHE;
const RICHTUNG = "eingehend";
const ZIEL_OBJECTIVE =
  "Staging call probe: ask one short question, wait for the answer, say goodbye and hang up the call.";
const ZIEL_BEGRUESSUNGSSATZ = "I am calling to check the connection and the greeting.";
const TAG_LAENGE = 10;
export const LISTE_OBERGRENZE = 30;
const ERGEBNIS_FRIST_MS = DAUER_GRENZE_S * MS_JE_SEKUNDE;
export const STIMMEN_NACHLAUF_QUELLEN = Object.freeze({
  versuche: EL_TERMINATION_RESULT_ATTEMPTS,
  abrufFristMs: EL_ABORT_PROVIDER_TIMEOUT_MS,
  pauseMs: ELEVENLABS_RESULT_POLL_STANDARD_MS,
  stimmenFristMs: STIMMEN_FRIST_MS,
});
const STIMMEN_NACHLAUF_FRIST_MS =
  STIMMEN_NACHLAUF_QUELLEN.versuche * STIMMEN_NACHLAUF_QUELLEN.abrufFristMs +
  (STIMMEN_NACHLAUF_QUELLEN.versuche - 1) * STIMMEN_NACHLAUF_QUELLEN.pauseMs +
  STIMMEN_NACHLAUF_QUELLEN.stimmenFristMs;
const GEGEN_VORLAUF_MS = 5000;
const GEGEN_NACHLAUF_MS = DAUER_GRENZE_S * MS_JE_SEKUNDE;
const KLINGELN_FENSTER_FAKTOR = 5;
const KLINGELN_NACHLAUF_MS = KLINGELN_FENSTER_FAKTOR * GEGEN_NACHLAUF_MS;
const ECHTE_UHR = Object.freeze({
  jetzt: () => Date.now(),
  warte: (ms) => new Promise((fertig) => setTimeout(fertig, ms)),
});

function leseRpc(text) {
  const eingabe = text.trim();
  const datenzeile = eingabe.split(/\r?\n/).find((zeile) => zeile.startsWith("data:")) ?? "";
  const roh = eingabe.startsWith("{") ? eingabe : datenzeile.slice("data:".length).trim();
  return roh === "" ? null : JSON.parse(roh);
}

const FEHLERKLASSEN = Object.freeze([
  ["nicht erlaubt", "ziel_nicht_erlaubt"],
  ["not allowed", "ziel_nicht_erlaubt"],
  ["forbidden", "ziel_nicht_erlaubt"],
  ["mandant", "mandant_fehlt"],
  ["tenant", "mandant_fehlt"],
  ["limit", "limit_erreicht"],
  ["budget", "limit_erreicht"],
  ["leitung", "leitung_belegt"],
  ["busy", "leitung_belegt"],
  ["timeout", "zeitueberschreitung"],
  ["nummer", "nummer_ungueltig"],
  ["number", "nummer_ungueltig"],
  ["unauthorized", "nicht_angemeldet"],
  ["anmeld", "nicht_angemeldet"],
  ["token", "nicht_angemeldet"],
]);
const UNKLARE_KLASSE = "unklar";
const FESTE_TEXTE = Object.freeze(
  Object.values(MCP_TEXTS).flatMap(({ denials, errors }) => [...Object.entries(denials), ...Object.entries(errors)]),
);

function textTeil(ergebnis) {
  const teile = Array.isArray(ergebnis?.content) ? ergebnis.content : [];
  return teile.find((teil) => typeof teil?.text === "string");
}

const AUSZUG_MAX = 120;
const LANGE_ZIFFERN = /\d{4,}/g;
const LANGES_WORT = /\S{20,}/g;
const MASKE = "…";

function auszugVon(wortlaut, token) {
  const ohneToken = token ? wortlaut.split(token).join(MASKE) : wortlaut;
  const einzeilig = ohneToken.replace(/\s+/g, " ").replace(/"/g, "'");
  const maskiert = einzeilig.replace(LANGES_WORT, MASKE).replace(LANGE_ZIFFERN, "#");
  return maskiert.trim().slice(0, AUSZUG_MAX);
}

function detailVon(ergebnis, token) {
  const wortlaut = textTeil(ergebnis)?.text ?? "";
  const fest = FESTE_TEXTE.find(([, text]) => text === wortlaut);
  if (fest !== undefined) return { detail: fest[0] };
  const klein = wortlaut.toLowerCase();
  const treffer = FEHLERKLASSEN.find(([stichwort]) => klein.includes(stichwort));
  const detail = treffer === undefined ? UNKLARE_KLASSE : treffer[1];
  const text = auszugVon(wortlaut, token);
  return text === "" ? { detail } : { detail, text };
}

function probeAnfrage({ abfrage, basis, token }, rpc) {
  return abfrage(`${basis}/intern/probe/mcp`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(ABFRAGE_FRIST_MS),
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...rpc }),
  });
}

async function werkzeug({ abfrage, basis, token, name, argumente, ohneStruktur = false }) {
  const rpc = { method: "tools/call", params: { name, arguments: argumente } };
  const antwort = await probeAnfrage({ abfrage, basis, token }, rpc);
  if (!antwort.ok) throw new Error(`mcp_http_${antwort.status}`);
  const ergebnis = leseRpc(await antwort.text())?.result;
  if (!ergebnis || ergebnis.isError || (!ohneStruktur && !ergebnis.structuredContent)) {
    const fehler = new Error(`mcp_${name}_fehlgeschlagen`);
    Object.assign(fehler, detailVon(ergebnis, token));
    throw fehler;
  }
  return { ...ergebnis.structuredContent, _meta: ergebnis._meta };
}

const GEGENSEITE = "counterparty";
const AGENT = "agent";

function textVon(zeile, rolle) {
  return zeile?.role === rolle ? String(zeile.text) : undefined;
}

function begruessungStelle(zeilen, rolle) {
  return zeilen.findIndex((zeile) => MIT_TEXT.test(textVon(zeile, rolle) ?? ""));
}

function rauschzeileBeantwortet(vorBegruessung) {
  return vorBegruessung.some(
    (zeile, index) => textVon(zeile, GEGENSEITE) !== undefined && vorBegruessung[index + 1]?.role === AGENT,
  );
}

function fremdsprachig(zeile) {
  const gesagt = String(zeile.text).toLowerCase().split(WORTGRENZE);
  if (gesagt.some((wort) => ENGLISCH.has(wort))) return false;
  return FREMDSPRACHEN.some((liste) => gesagt.filter((wort) => liste.has(wort)).length >= MIN_FREMDWOERTER);
}

function befundeVon(zeilen, stand) {
  const stelle = begruessungStelle(zeilen, GEGENSEITE);
  const davor = stelle < 0 ? zeilen : zeilen.slice(0, stelle);
  const danach = stelle < 0 ? [] : zeilen.slice(stelle + 1);
  const gefunden = {
    rauschzeile_beantwortet: rauschzeileBeantwortet(davor),
    vorspann_stumm: stand.failure_reason === VORSPANN_WAHL_GRUND.NICHT_ABGESPIELT,
    antwort_falsche_sprache: danach.some(fremdsprachig),
  };
  return Object.keys(gefunden).filter((name) => gefunden[name]);
}

function ueberlappung(bisher, fenster) {
  for (let laenge = Math.min(bisher.length, fenster.length); laenge > 0; laenge -= 1) {
    if (bisher.slice(-laenge).every((zeile, index) => zeile.role === fenster[index].role && zeile.text === fenster[index].text)) return laenge;
  }
  return 0;
}

function verlaufNeu(rolle) {
  return { rolle, zeilen: [], eroeffnungMs: undefined, naechsteMs: undefined };
}

function verlaufAufnehmen(verlauf, fenster, jetzt) {
  const zeilen = [...verlauf.zeilen, ...fenster.slice(ueberlappung(verlauf.zeilen, fenster))];
  const index = begruessungStelle(zeilen, verlauf.rolle);
  if (index < 0) return { ...verlauf, zeilen };
  return {
    rolle: verlauf.rolle,
    zeilen,
    eroeffnungMs: verlauf.eroeffnungMs ?? jetzt,
    naechsteMs: verlauf.naechsteMs ?? (zeilen.length > index + 1 ? jetzt : undefined),
  };
}

function verlaufErgebnis(verlauf, endeMs) {
  const gegenseite = verlauf.zeilen.map((zeile) => textVon(zeile, AGENT)).filter((text) => text !== undefined);
  const stillstandSekunden =
    verlauf.eroeffnungMs === undefined
      ? undefined
      : ((verlauf.naechsteMs ?? endeMs) - verlauf.eroeffnungMs) / MS_JE_SEKUNDE;
  const mitText = gegenseite.filter((text) => MIT_TEXT.test(text));
  return {
    zeilen: verlauf.zeilen,
    gegenseite,
    begruessung: mitText[0],
    begruessungAntwort: mitText.length > 1,
    stillstandSekunden,
  };
}

function startMs(stand) {
  const ms = Date.parse(stand.started_at);
  if (!Number.isFinite(ms)) throw new Error("probe_startzeit_unlesbar");
  return ms;
}

function wiederholungen(starts) {
  return starts.filter((ms, index) => {
    const abstand = ms - starts[index - 1];
    return abstand >= ABSTAND_MS && abstand <= WIEDERHOLUNG_BIS_MS;
  }).length;
}

async function gegenAnruf(ruf, probeStartMs, nachlaufMs) {
  const { calls } = await ruf("list_calls", {});
  for (const anruf of calls.filter((eintrag) => eintrag.direction === "inbound")) {
    const gegen = await ruf("get_call_status", { call_id: anruf.id });
    const nach = Date.parse(gegen.started_at) - probeStartMs;
    if (nach >= -GEGEN_VORLAUF_MS && nach <= nachlaufMs) return gegen;
  }
  return undefined;
}

function laufenderGegenanruf(calls, probeStartMs) {
  return calls.find((eintrag) => {
    const nach = Date.parse(eintrag.startedAt) - probeStartMs;
    return (
      eintrag.direction === "inbound" &&
      !ENDSTATUS.includes(eintrag.status) &&
      nach >= -GEGEN_VORLAUF_MS &&
      nach <= GEGEN_NACHLAUF_MS
    );
  });
}

async function gegenSuchen(ruf, probeStartMs) {
  const { calls } = await ruf("list_calls", {});
  return laufenderGegenanruf(calls, probeStartMs)?.id;
}

const stimmenAnzahlVon = (gegen) => gegen?._meta?.[STIMMEN_ANZAHL_META_KEY];

const klingelnSekundenVon = (gegen, probeStartMs) =>
  gegen === undefined ? undefined : (Date.parse(gegen.started_at) - probeStartMs) / MS_JE_SEKUNDE;

async function gegenLesen({ ruf, uhr, probeStartMs, lesen, nachlaufMs }) {
  for (let gewartetMs = 0; ; gewartetMs += TAKT_MS) {
    const wert = lesen(await gegenAnruf(ruf, probeStartMs, nachlaufMs), probeStartMs);
    if (wert !== undefined || gewartetMs >= STIMMEN_NACHLAUF_FRIST_MS) return wert;
    await uhr.warte(TAKT_MS);
  }
}

function startLeser(ruf) {
  const bekannt = new Map();
  return async (anruf) => {
    if (!bekannt.has(anruf.id)) bekannt.set(anruf.id, startMs(await ruf("get_call_status", { call_id: anruf.id })));
    return bekannt.get(anruf.id);
  };
}

function drossel(uhr, abstandMs) {
  let letzter;
  return async () => {
    if (abstandMs > 0 && letzter !== undefined) {
      const rest = letzter + abstandMs - uhr.jetzt();
      if (rest > 0) await uhr.warte(rest);
    }
    letzter = uhr.jetzt();
  };
}

const LESE_WERKZEUGE = new Set(["list_calls", "get_call_status", "get_call_result", "get_agent_number"]);

function beobachterBauen({ ruf, abbrechen, uhr }) {
  return async (callId) => {
    const beginn = uhr.jetzt();
    let eigen = verlaufNeu(GEGENSEITE);
    let gegen = verlaufNeu(AGENT);
    let gegenId;
    const ergebnis = (stand, jetzt) => ({ stand, eigeneZeilen: eigen.zeilen, ...verlaufErgebnis(gegen, jetzt) });
    for (;;) {
      const stand = await ruf("get_call_status", { call_id: callId });
      const jetzt = uhr.jetzt();
      eigen = verlaufAufnehmen(eigen, stand.last_transcript_lines, jetzt);
      if (ENDSTATUS.includes(stand.status)) return ergebnis(stand, jetzt);
      gegenId ??= await gegenSuchen(ruf, startMs(stand));
      if (gegenId !== undefined) {
        const gegenStand = await ruf("get_call_status", { call_id: gegenId });
        gegen = verlaufAufnehmen(gegen, gegenStand.last_transcript_lines, uhr.jetzt());
      }
      if (jetzt - beginn >= DAUER_GRENZE_S * MS_JE_SEKUNDE) {
        await abbrechen(callId);
        return ergebnis(await ruf("get_call_status", { call_id: callId }), jetzt);
      }
      await uhr.warte(TAKT_MS);
    }
  }
}

export function anruferBauen({ basis, token, ziel, auftraggeber, vorname, abfrage, uhr = ECHTE_UHR, abstandMs = 0 }) {
  const platz = drossel(uhr, abstandMs);
  const aufruf = async (angaben) => {
    await platz();
    return werkzeug({ abfrage, basis, token, ...angaben });
  };
  const ruf = (name, argumente) => aufruf({ name, argumente: LESE_WERKZEUGE.has(name) ? { ...argumente, language: SPRACHE } : argumente });
  const zielNorm = normalisiert(ziel);
  const abbrechen = (callId) => aufruf({ name: "cancel_call", argumente: { call_id: callId }, ohneStruktur: true });

  let probeStartMs = Number.NaN;
  let probeCallId;
  const beobachten = beobachterBauen({ ruf, abbrechen, uhr });

  async function ergebnisAbwarten(callId) {
    const beginn = uhr.jetzt();
    for (;;) {
      const ergebnis = await ruf("get_call_result", { call_id: callId }).catch(() => undefined);
      const text = ergebnis?.result_summary;
      if (ergebnis?.result_pending !== true && typeof text === "string" && text.trim() !== "") return true;
      if (uhr.jetzt() - beginn >= ERGEBNIS_FRIST_MS) return false;
      await uhr.warte(TAKT_MS);
    }
  }

  return {
    eigeneNummer: async () => (await ruf("get_agent_number", {})).number,
    tagesstand: async () => {
      const { calls } = await ruf("list_calls", {});
      const heute = new Date(uhr.jetzt()).toISOString().slice(0, TAG_LAENGE);
      const startVon = startLeser(ruf);
      const tag = (ms) => new Date(ms).toISOString().slice(0, TAG_LAENGE);
      if (calls.length >= LISTE_OBERGRENZE) {
        const tage = [];
        for (const anruf of calls) tage.push(tag(await startVon(anruf)));
        if (!tage.some((eintrag) => eintrag < heute)) throw new Error("probe_tageszaehl_unklar");
      }
      const eigene = calls.filter((anruf) => anruf.direction === "outbound" && anruf.counterparty === zielNorm);
      const starts = [];
      for (const anruf of eigene) starts.push(await startVon(anruf));
      const heutige = starts.filter((ms) => tag(ms) === heute).sort((frueher, spaeter) => frueher - spaeter);
      return { erstversuche: heutige.length - wiederholungen(heutige), anrufe: heutige.length };
    },
    offeneBeenden: async () => {
      const { calls } = await ruf("list_calls", {});
      const offene = calls.filter(
        (anruf) => anruf.direction === "outbound" && anruf.counterparty === zielNorm && !ENDSTATUS.includes(anruf.status),
      );
      for (const anruf of offene) await abbrechen(anruf.id);
      return offene.length;
    },
    ergebnisVorgetragen: () => ergebnisAbwarten(probeCallId),
    stimmenAnzahl: () => gegenLesen({ ruf, uhr, probeStartMs, lesen: stimmenAnzahlVon, nachlaufMs: GEGEN_NACHLAUF_MS }),
    klingelnSekunden: () => gegenLesen({ ruf, uhr, probeStartMs, lesen: klingelnSekundenVon, nachlaufMs: KLINGELN_NACHLAUF_MS }),
    anrufen: async ({ ziel: nummer }) => {
      const platziert = await ruf("place_call", {
        to: normalisiert(nummer),
        objective: ZIEL_OBJECTIVE,
        opening_sentence: ZIEL_BEGRUESSUNGSSATZ,
        language: SPRACHE,
      });
      let beobachtet;
      try {
        beobachtet = await beobachten(platziert.call_id);
      } catch (fehler) {
        await abbrechen(platziert.call_id).catch(() => undefined);
        throw fehler;
      }
      const { stand, eigeneZeilen, begruessung, begruessungAntwort, gegenseite, stillstandSekunden } = beobachtet;
      const befunde = befundeVon(eigeneZeilen, stand);
      probeStartMs = Date.parse(stand.started_at);
      probeCallId = platziert.call_id;
      return {
        annahmeSekunden: (Date.parse(stand.answered_at) - Date.parse(stand.started_at)) / MS_JE_SEKUNDE,
        begruessung,
        begruessungAntwort,
        gegenseite,
        stillstandSekunden,
        sprache: SPRACHE,
        auftraggeber,
        vorname,
        richtung: RICHTUNG,
        dauerSekunden: stand.duration_s,
        status: stand.status,
        ...(befunde.length > 0 && { befunde }),
      };
    },
  };
}

const ZUGANG = Object.freeze({
  basis: env.STAGING_URL,
  token: env.STAGING_PROBE_TOKEN,
  abfrage: (...argumente) => fetch(...argumente),
});
const SOLL = Object.freeze({ auftraggeber: env.STAGING_PROBE_AUFTRAGGEBER, vorname: env.STAGING_PROBE_VORNAME });

export const anrufer = {
  ...anruferBauen({ ...ZUGANG, ...SOLL, ziel: env.STAGING_PROBE_ZIEL, abstandMs: ROUTEN_ABSTAND_MS }),
  vorab: vorabBauen({ ...SOLL, senden: (rpc) => probeAnfrage(ZUGANG, rpc) }),
};
