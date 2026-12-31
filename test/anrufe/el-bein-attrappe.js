import { EventEmitter } from "node:events";
import http from "node:http";

import { makeTelnyxSigner, nowSeconds } from "../helpers.js";
import { elInboundInitSpawnEnv } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const HTTP_SERVER_FEHLER = 500;
const AUDIO_BYTES = 200_000;
const NUMMER_PRAEFIX = "+4915112377";
const EINMAL = 1;
const NUMMER_STELLEN = 3;

export const calleeVon = (callId) => `cc_callee_${callId}`;
export const elVon = (callId) => `cc_el_${callId}`;
export const meldePfad = (callId, leitung) => `/voice/vorspann?callId=${callId}${leitung === elVon(callId) ? "&bein=el" : ""}`;

let vorAuflegenHaken = async () => {};
export function setzeVorAuflegenHaken(haken) {
  vorAuflegenHaken = haken;
}

const vorHangupAntwort = (url) => (url.endsWith("/actions/hangup") ? vorAuflegenHaken(url) : undefined);

function ohneWahlBeantwortet(url, res, abgelehnteBefehle) {
  if (abgelehnteBefehle.has(url)) {
    res.writeHead(HTTP_SERVER_FEHLER, { "content-type": "application/json" });
    res.end(JSON.stringify({ errors: [{ code: "99", title: "Fehler" }] }));
    return true;
  }
  if (!url.startsWith("/v1/text-to-speech/")) return false;
  res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
  res.end(Buffer.alloc(AUDIO_BYTES, 1));
  return true;
}

const callIdAus = (befehl) => befehl.replace(/^vorspann-/, "").replace(/-el$/, "");

function zurueckhaltung() {
  let aktiv = null;
  return {
    pruefe: (pfad, rumpf, res) => {
      const halt = aktiv;
      if (!halt?.passt(pfad, rumpf)) return undefined;
      halt.angekommen.push(pfad);
      res.once("close", () => res.writableFinished || halt.abgebrochen.push(pfad));
      return halt.frei.promise;
    },
    beginne: (passt) => {
      const halt = { passt, angekommen: [], abgebrochen: [], frei: Promise.withResolvers() };
      aktiv = halt;
      const gibFrei = () => {
        aktiv = null;
        halt.frei.resolve();
      };
      return { angekommen: halt.angekommen, abgebrochen: halt.abgebrochen, gibFrei };
    },
  };
}

export async function starteAttrappe(vorElAntwort = async () => {}, wahlAblehnung = null, vorWahlAntwort = async () => {}) {
  const pfade = [];
  const anfragen = [];
  const waehlbefehle = [];
  const waehlaufrufe = [];
  const rohkoerper = [];
  const ereignisse = new EventEmitter();
  const abgelehnteBefehle = new Set();
  const halten = zurueckhaltung();
  const vorWahl = (befehl, res) => {
    if (!befehl) return undefined;
    const callId = callIdAus(befehl);
    return befehl.endsWith("-el") ? vorElAntwort(res, callId) : vorWahlAntwort(callId, res);
  };
  const server = http.createServer((req, res) => {
    let roh = "";
    req.on("data", (teil) => (roh += teil));
    req.on("end", async () => {
      pfade.push(req.url);
      rohkoerper.push(roh);
      anfragen.push({ methode: req.method, pfad: req.url });
      const gehalten = halten.pruefe(req.url, roh, res);
      ereignisse.emit("aenderung");
      await gehalten;
      if (ohneWahlBeantwortet(req.url, res, abgelehnteBefehle)) return;
      await vorHangupAntwort(req.url);
      const waehlaufruf = req.url === "/v2/calls" ? JSON.parse(roh) : null;
      if (waehlaufruf) waehlaufrufe.push(waehlaufruf);
      const befehl = waehlaufruf ? waehlaufruf.command_id : "";
      if (befehl) waehlbefehle.push(befehl);
      const wahlFrei = vorWahl(befehl, res);
      ereignisse.emit("aenderung");
      await wahlFrei;
      if (res.writableEnded) return;
      if (waehlaufruf && wahlAblehnung) {
        res.writeHead(wahlAblehnung, { "content-type": "application/json" });
        return res.end(JSON.stringify({ errors: [{ detail: "abgelehnt" }] }));
      }
      const istEl = befehl.endsWith("-el");
      const callId = callIdAus(befehl);
      const kennung = istEl ? elVon(callId) : calleeVon(callId);
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: { call_control_id: kennung, result: "ok" } }));
    });
  });
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  return {
    pfade,
    anfragen,
    waehlbefehle,
    waehlaufrufe,
    rohkoerper,
    ereignisse,
    halteZurueck: halten.beginne,
    lehneWiedergabeAb: (callId) => abgelehnteBefehle.add(`/v2/calls/${calleeVon(callId)}/actions/playback_start`),
    lehneAuflegenAb: (leitung) => abgelehnteBefehle.add(`/v2/calls/${leitung}/actions/hangup`),
    halteAntwortZurueck: (pfad) => halten.beginne((gerufen) => gerufen === pfad).gibFrei,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise((fertig) => server.close(fertig));
    },
  };
}

export function vorspannUmgebung({ attrappe, signer, publicUrl, kennung }) {
  return {
    ...elInboundInitSpawnEnv(`agent_${kennung}`),
    ELEVENLABS_OUTBOUND_ENABLED: "true",
    ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
    ELEVENLABS_OUTBOUND_VORSPANN: "true",
    TELNYX_CALL_CONTROL_APP_ID: `cc_app_${kennung}`,
    ELEVENLABS_API_KEY: `test-key-${kennung}`,
    ELEVENLABS_API_BASE: attrappe.url,
    ELEVENLABS_AGENT_PHONE_NUMBER_ID: `phnum_global_${kennung}`,
    ELEVENLABS_RESULT_POLL_MS: "60000",
    TELNYX_API_BASE: attrappe.url,
    TELNYX_API_KEY: `KEYtest-${kennung}`,
    TELNYX_CONNECTION_ID: `conn_${kennung}`,
    TELNYX_ACCOUNT_SID: `acct_${kennung}`,
    SKIP_TWILIO_SIGNATURE_CHECK: "false",
    TELNYX_PUBLIC_KEY: signer.publicKeyBase64,
    PUBLIC_URL: publicUrl,
  };
}

export function neueAnrufNummer(zaehler) {
  return `${NUMMER_PRAEFIX}${String(zaehler + EINMAL).padStart(NUMMER_STELLEN, "0")}`;
}

export async function starteAnruf(srv, nummer, { kopf = {}, ...auftrag } = {}) {
  const anfrage = {
    method: "POST",
    headers: { "content-type": "application/json", ...kopf },
    body: JSON.stringify({
      to: nummer,
      objective: "Termin am Donnerstag vereinbaren",
      opening_sentence: "Es geht um Folgendes: Termin am Donnerstag vereinbaren.",
      ...auftrag,
    }),
  };
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, anfrage);
  return { status: antwort.status, koerper: await antwort.json() };
}

export async function legeAnruf(srv, nummer, angaben) {
  return (await starteAnruf(srv, nummer, angaben)).koerper.callId;
}

export function meldeAbgehoben({ srv, signer }, callId, { gemeldetUm } = {}) {
  const roh = JSON.stringify({ data: { id: `evt-3553-${callId}`, event_type: "call.answered", occurred_at: gemeldetUm, payload: { call_control_id: calleeVon(callId) } } });
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${srv.localUrl}/voice/vorspann?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": signer.sign(zeit, roh) },
    body: roh,
  });
}

export const hebeAb = (srv, signer, callId) => meldeAbgehoben({ srv, signer }, callId);

const wahlFuer = ({ waehlaufrufe }, befehl) => waehlaufrufe.find(({ command_id: gewaehlt }) => gewaehlt === befehl);
export const calleeAdresse = (attrappe, callId) => wahlFuer(attrappe, `vorspann-${callId}`).webhook_url;
export const elAdresse = (attrappe, callId) => wahlFuer(attrappe, `vorspann-${callId}-el`).webhook_url;

let meldungZaehler = 0;

export async function meldeAnAdresse({ srv, signer }, adresse, { typ, leitung, status }) {
  const { pathname, search } = new URL(adresse);
  const roh = JSON.stringify({ data: { id: `evt-adresse-${(meldungZaehler += 1)}`, event_type: typ, payload: { call_control_id: leitung, ...(status && { status }) } } });
  const zeit = String(nowSeconds());
  const antwort = await abrufMitFrist(`${srv.localUrl}${pathname}${search}`, {
    method: "POST",
    headers: { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": signer.sign(zeit, roh) },
    body: roh,
  });
  if (antwort.status !== HTTP_OK) throw new Error(`Hermes nimmt die Meldung ${typ} nicht an: ${antwort.status}`);
}

export const verbindungen = ({ pfade, rohkoerper }, callId) =>
  pfade.flatMap((pfad, stelle) =>
    pfad.endsWith("/actions/bridge") && pfad.includes(callId) ? [{ von: pfad.split("/").at(-3), zu: JSON.parse(rohkoerper[stelle]).call_control_id }] : [],
  );

export { makeTelnyxSigner };
