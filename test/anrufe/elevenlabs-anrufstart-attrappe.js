import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { stelleZu } from "../../scripts/ersatz/hilfe.mjs";
import { CONVERSATION_IN_PROGRESS } from "../fixtures/elevenlabs-conversations.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { nummernEintrag } from "../gemeinsam/el-nummernkonto.js";
import { attrappenFehler } from "../gemeinsam/instanz-ausgabe.js";
import { hebeAusgabenAuf } from "../gemeinsam/instanz-ausgabe.js";
import { EL_INBOUND_ACCESS_BOOT_ENV, nowSeconds } from "../helpers.js";
import { initBindungsKoerper } from "../_iel-inbound-harness.js";
import { warteBis } from "../pg-helpers.js";
import { starteAttrappe } from "./attrappen-server.js";
import { calleeVon, elVon, meldePfad } from "./el-bein-attrappe.js";

const HTTP_OK = 200;
const START_PFAD = "/v1/convai/sip-trunk/outbound-call";
const KONVERSATION_PFAD = "/v1/convai/conversations/";
const KONVERSATIONSLISTE_PFAD = "/v1/convai/conversations?";
const WAHL_PFAD = "/v2/calls";
const AGENT_PFAD = "/v1/convai/agents/";
const TTS_PFAD = "/v1/text-to-speech/";
const AUDIO_BYTES = 200_000;
const EL_BEIN_ENDUNG = "-el";
const gewaehlterBefehl = (anfrage) => anfrage.body.command_id ?? "";
const INIT_PFAD = "/webhooks/elevenlabs/init";
const INIT_TOKEN_KOPF = "x-hermes-init-token";
const KONVERSATION_VORSATZ = "conv_";
const AUFLEGEN = /^\/v2\/calls\/(cc_(?:callee|el)_(.+))\/actions\/hangup$/;
let ereignisZaehler = 0;
const meldeFehler = (fehler) => console.error("[attrappe] ereignis:", fehler.message);
const AUFLEGEN_PFAD = /^\/v2\/calls\/([^/]+)\/actions\/hangup$/;
const NUMMER_PFAD = /^\/v1\/convai\/phone-numbers\/([^/?]+)$/;
const ABSENDERNUMMER = "+4915112997400";
const LEITUNG_PFAD = /^\/v2\/calls\/([^/]+)$/;
const AUFLEGEN_SCHRITT = "Auflegen";
const AUFGELEGT = "call.hangup";

function zaehlendesWarten(kontext, wartestellen, ereignisse) {
  return async ({ name, callId }, optionen, bedingung) => {
    const stelle = { name, callId, pruefungen: 0, ereignisse: 0 };
    const zaehle = () => (stelle.ereignisse += 1);
    for (const quelle of optionen.quellen) quelle.on("aenderung", zaehle);
    try {
      return await warteBis(kontext, optionen, () => {
        stelle.pruefungen += 1;
        return bedingung();
      });
    } finally {
      for (const quelle of optionen.quellen) quelle.off("aenderung", zaehle);
      wartestellen.push(stelle);
      ereignisse.emit("aenderung", "attrappe");
    }
  };
}

function warteKontext(t, wartestellen, ereignisse) {
  if (!t?.signal) {
    throw new Error("Die Anrufstart-Attrappe braucht den Testkontext t mit t.signal: die Zeitgrenze des Tests ist die einzige Frist");
  }
  const schluss = new AbortController();
  const kontext = { signal: AbortSignal.any([t.signal, schluss.signal]) };
  kontext.zaehle = zaehlendesWarten(kontext, wartestellen, ereignisse);
  return { kontext, schluss };
}

function festhalten(eigeneFehler, fehler, ereignisse) {
  eigeneFehler.push(fehler.message);
  attrappenFehler.add(fehler.message);
  hebeAusgabenAuf();
  meldeFehler(fehler);
  ereignisse.emit("aenderung", "attrappe");
}

function warteAufElWahl({ kontext, ereignisse, callId }, elGewaehlt) {
  return kontext.zaehle({ name: "EL-Wahl", callId }, { quellen: [ereignisse] }, () => elGewaehlt(callId));
}

async function mitSchritt(callId, schritt, lauf) {
  try {
    return await lauf();
  } catch (fehler) {
    throw new Error(`Anruf ${callId} Schritt ${schritt}: ${fehler.message}`, { cause: fehler });
  }
}

function signaturKopf(signer, roh) {
  if (!signer) return {};
  const zeit = String(nowSeconds());
  return { "telnyx-timestamp": zeit, "telnyx-signature-ed25519": signer.sign(zeit, roh) };
}

async function sendeEreignis({ url, signer }, callId, { typ, bein, status }) {
  const payload = { call_control_id: bein, ...(status ? { status } : {}) };
  const ereignis = { data: { id: `evt-pg-${(ereignisZaehler += 1)}`, event_type: typ, payload } };
  const roh = JSON.stringify(ereignis);
  const sende = () =>
    abrufMitFrist(`${url}${meldePfad(callId, bein)}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...signaturKopf(signer, roh) },
      body: roh,
    });
  const antwort = await (typ === AUFGELEGT ? stelleZu(sende) : sende());
  assert.equal(antwort.status, HTTP_OK, await antwort.text());
}

async function sendeNachBindung(sende, url, callId) {
  await sende(url, callId, { typ: "call.playback.ended", bein: calleeVon(callId), status: "completed" });
  await sende(url, callId, { typ: "call.answered", bein: elVon(callId) });
}

async function bindeGespraech({ url, agentId }, callId, { streamToken, from }) {
  const koerper = {
    ...initBindungsKoerper({ bindung: streamToken, agentId, conversationId: `${KONVERSATION_VORSATZ}${callId}` }),
    called_number: from,
  };
  const antwort = await abrufMitFrist(`${url}${INIT_PFAD}`, {
    method: "POST",
    headers: { "content-type": "application/json", [INIT_TOKEN_KOPF]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
    body: JSON.stringify(koerper),
  });
  assert.equal(antwort.status, HTTP_OK, await antwort.text());
}

const callIdVon = (befehl) => befehl.replace(/^vorspann-/, "").replace(/-el$/, "");
const jsonAntwort = (res, payload, status = HTTP_OK) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
};

async function beantworteAuftrag(res, { startantwort, kennung }) {
  const angenommen = { success: true, message: "Success", conversation_id: kennung, sip_call_id: "sip_gw0" };
  const { status, koerper } = (await startantwort?.()) ?? { status: HTTP_OK, koerper: angenommen };
  jsonAntwort(res, koerper, status);
}

async function beantworteGespraech(res, { gespraechsantwort, gespraech }) {
  const { status, koerper } = (await gespraechsantwort?.()) ?? { status: HTTP_OK, koerper: gespraech };
  jsonAntwort(res, koerper, status);
}

async function beantworteNummer(res, { nummernantworten, kennung }) {
  const { status, koerper } = (await nummernantworten[kennung]?.()) ?? { status: HTTP_OK, koerper: nummernEintrag(kennung, ABSENDERNUMMER) };
  jsonAntwort(res, koerper, status);
}

const abgefragteNummer = ({ methode, pfad }) => (methode === "GET" ? NUMMER_PFAD.exec(pfad)?.[1] : undefined);

function beantworteSprachausgabe(res) {
  res.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
  res.end(Buffer.alloc(AUDIO_BYTES, 1));
}

const AUFLEGEFEHLER = { 422: { code: "90018", title: "Call has already ended" } };

function beantworteAuflegen(res, status = HTTP_OK) {
  const fehler = AUFLEGEFEHLER[status] ?? { code: "10007", title: "Fehler" };
  jsonAntwort(res, status === HTTP_OK ? { data: { result: "ok" } } : { errors: [fehler] }, status);
}

const gespraechsliste = (gespraeche) => ({ conversations: Object.keys(gespraeche).map((kennung) => ({ conversation_id: kennung })), has_more: false });

const startdatenVon = (variablen) => (variablen ? { conversation_initiation_client_data: { dynamic_variables: variablen } } : {});

function beendetBeimAnbieter(anfragen, callId) {
  assert.ok(callId, "ohne Anruf-ID laesst sich das Beenden keinem Anruf zuordnen");
  const beinPfade = [calleeVon(callId), elVon(callId)].map((bein) => `/v2/calls/${bein}/actions/hangup`);
  const konversationPfad = `${KONVERSATION_PFAD}${KONVERSATION_VORSATZ}${callId}`;
  return anfragen.some((a) => (a.methode === "DELETE" && a.pfad === konversationPfad) || beinPfade.includes(a.pfad));
}

function gespraechBeendetBeimAnbieter(anfragen, konversation) {
  assert.ok(konversation, "ohne Gespraechs-ID laesst sich das Beenden keinem Anruf zuordnen");
  const callId = konversation.slice(KONVERSATION_VORSATZ.length);
  const beinPfade = [calleeVon(callId), elVon(callId)].map((bein) => `/v2/calls/${bein}/actions/hangup`);
  return anfragen.some(
    (a) => (a.methode === "DELETE" && a.pfad === KONVERSATION_PFAD + konversation) || beinPfade.includes(a.pfad),
  );
}

const aufgelegteLeitungen = (anfragen) =>
  anfragen.flatMap(({ methode, pfad }) => (methode === "POST" && AUFLEGEN_PFAD.exec(pfad)?.slice(1)) || []);

function auskunftZu(pfad, { agent, gespraeche }) {
  if (LEITUNG_PFAD.test(pfad)) return { data: { record_type: "call", is_alive: true } };
  if (pfad.startsWith(KONVERSATIONSLISTE_PFAD)) return gespraechsliste(gespraeche);
  return pfad.startsWith(AGENT_PFAD) ? agent : null;
}

function abfragenIn(anfragen) {
  const gelesen = (passt) => anfragen.filter(({ methode, pfad }) => methode === "GET" && passt(pfad)).length;
  return {
    leitungsabfragen: (leitung) => gelesen((pfad) => LEITUNG_PFAD.exec(pfad)?.[1] === leitung),
    gespraechsabfragen: (konversation) => gelesen((pfad) => pfad === KONVERSATION_PFAD + konversation),
    auflegebefehle: () => anfragen.filter(({ methode, pfad }) => methode === "POST" && pfad.endsWith("/actions/hangup")).map(({ pfad }) => pfad),
    sprachausgaben: () => anfragen.filter(({ pfad }) => pfad.startsWith(TTS_PFAD)).length,
  };
}

const startsVon = (anfragen) =>
  anfragen.filter(
    (a) =>
      a.methode === "POST" &&
      (a.pfad.startsWith(START_PFAD) || (a.pfad === WAHL_PFAD && !gewaehlterBefehl(a).endsWith(EL_BEIN_ENDUNG))),
  );

export const starteAnrufstartAttrappeMitKontext = ({ signer, kontext }) => starteAnrufstartAttrappe({ signer, t: kontext });

export async function starteAnrufstartAttrappe({ signer, t, gespraechskennung, startantwort, gespraeche = {}, fertigeGespraeche = {}, gespraechsantwort, nummernantworten = {}, auflegeantworten = [], agent = {} } = {}) {
  const sende = (url, callId, daten) => sendeEreignis({ url, signer }, callId, daten);
  const anfragen = [];
  const instanzen = new Map();
  const besitzer = new Map();
  const aufgelegteAnrufe = new Set();
  const laeufe = new Set();
  const eigeneFehler = [];
  const ereignisse = new EventEmitter();
  const wartestellen = [];
  const { kontext, schluss } = warteKontext(t, wartestellen, ereignisse);
  const besitzerVon = (callId) => besitzer.get(callId) ?? [...instanzen.values()].at(-1);
  const elGewaehlt = (callId) =>
    anfragen.some((a) => a.pfad === WAHL_PFAD && gewaehlterBefehl(a) === `vorspann-${callId}${EL_BEIN_ENDUNG}`);

  function imHintergrund(lauf) {
    const festgehalten = new Promise((fertig) => setImmediate(fertig))
      .then(lauf)
      .catch((fehler) => festhalten(eigeneFehler, fehler, ereignisse))
      .finally(() => laeufe.delete(festgehalten));
    laeufe.add(festgehalten);
  }

  async function nimmAn(callId, hermes) {
    const schritt = (name, lauf) => mitSchritt(callId, name, lauf);
    await schritt("Annahme", () => sende(hermes.url, callId, { typ: "call.answered", bein: calleeVon(callId) }));
    await schritt("EL-Wahl", () => warteAufElWahl({ kontext, ereignisse, callId }, elGewaehlt));
    await schritt("Bindung", async () => bindeGespraech(hermes, callId, await hermes.leseAnruf(callId, kontext)));
    await schritt("Ereignis", () => sendeNachBindung(sende, hermes.url, callId));
  }

  function beantworteWahl(anfrage, res) {
    const befehl = gewaehlterBefehl(anfrage);
    const callId = callIdVon(befehl);
    const calleeBein = !befehl.endsWith(EL_BEIN_ENDUNG);
    const hermes = instanzen.get(new URL(anfrage.body.webhook_url).host);
    if (hermes && calleeBein) {
      besitzer.set(callId, hermes);
      imHintergrund(() => nimmAn(callId, hermes));
    }
    jsonAntwort(res, { data: { call_control_id: `cc_${calleeBein ? "callee" : "el"}_${callId}`, result: "ok" } });
  }

  function beantworteAufgelegt([, bein, callId], res) {
    aufgelegteAnrufe.add(callId);
    imHintergrund(() =>
      mitSchritt(callId, AUFLEGEN_SCHRITT, () => sende(besitzerVon(callId).url, callId, { typ: AUFGELEGT, bein })),
    );
    jsonAntwort(res, { data: { result: "ok" } });
  }

  function beantworteKonversation(anfrage, res) {
    const konversation = anfrage.pfad.slice(KONVERSATION_PFAD.length);
    const beendet = anfrage.methode === "GET" && aufgelegteAnrufe.has(konversation.slice(KONVERSATION_VORSATZ.length));
    const abgeschlossen = beendet ? { status: "done", metadata: { call_duration_secs: 1, error: null } } : {};
    return beantworteGespraech(res, { gespraechsantwort: anfrage.pfad.startsWith(KONVERSATION_PFAD) ? gespraechsantwort : null, gespraech: { ...CONVERSATION_IN_PROGRESS, conversation_id: konversation, ...startdatenVon(gespraeche[konversation]), ...abgeschlossen, ...fertigeGespraeche[konversation] } });
  }

  function beantworte(anfrage, res) {
    if (anfrage.pfad.startsWith(TTS_PFAD)) return beantworteSprachausgabe(res);
    const aufgelegt = AUFLEGEN.exec(anfrage.pfad);
    if (anfrage.pfad === WAHL_PFAD) return beantworteWahl(anfrage, res);
    if (aufgelegt) return beantworteAufgelegt(aufgelegt, res);
    if (AUFLEGEN_PFAD.test(anfrage.pfad)) return beantworteAuflegen(res, auflegeantworten.shift());
    const nummer = abgefragteNummer(anfrage);
    if (nummer) return beantworteNummer(res, { nummernantworten, kennung: nummer });
    const auskunft = auskunftZu(anfrage.pfad, { agent, gespraeche });
    if (auskunft) return jsonAntwort(res, auskunft);
    if (anfrage.pfad.startsWith(START_PFAD)) return beantworteAuftrag(res, { startantwort, kennung: gespraechskennung ?? `conv_gw0_${anfragen.length}` });
    return beantworteKonversation(anfrage, res);
  }

  const attrappe = await starteAttrappe((req, res) => {
    let roh = "";
    req.on("data", (stueck) => (roh += stueck));
    req.on("end", () => {
      const anfrage = { methode: req.method, pfad: req.url, body: JSON.parse(roh || "{}") };
      anfragen.push(anfrage);
      beantworte(anfrage, res);
      ereignisse.emit("aenderung", "attrappe");
    });
  });
  return {
    url: attrappe.url,
    ereignisse,
    wartestellen: () => wartestellen.map((stelle) => ({ ...stelle })),
    starts: () => startsVon(anfragen),
    elevenLabsAuftraege: () => anfragen.filter(({ methode, pfad }) => methode === "POST" && pfad === START_PFAD).map(({ body }) => body),
    telnyxWahlen: () => anfragen.filter(({ methode, pfad }) => methode === "POST" && pfad === WAHL_PFAD).map(({ body }) => body),
    aufgelegteLeitungen: () => aufgelegteLeitungen(anfragen),
    ...abfragenIn(anfragen),
    beendetGespraech: (konversation) => gespraechBeendetBeimAnbieter(anfragen, konversation),
    beendetAnruf: (callId) => beendetBeimAnbieter(anfragen, callId),
    verbinde: (ziel) => instanzen.set(ziel.host, ziel),
    legtAuf: (konversation) => {
      const callId = konversation.slice(KONVERSATION_VORSATZ.length);
      return sende(besitzerVon(callId).url, callId, { typ: AUFGELEGT, bein: calleeVon(callId) });
    },
    fehler: () => [...eigeneFehler],
    schliessen: async () => {
      schluss.abort();
      while (laeufe.size > 0) await Promise.allSettled([...laeufe]);
      eigeneFehler.forEach((meldung) => attrappenFehler.delete(meldung));
      await attrappe.close();
    },
  };
}
