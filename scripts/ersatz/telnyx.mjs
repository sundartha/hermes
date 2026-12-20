import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";

import { antworteJson, HTTP_OK, jsonVon, pfadMitAbfrage, sendeAnHermes } from "./hilfe.mjs";

const SCHLUESSEL_PFAD = "/ersatz/telnyx-schluessel";
const WAHL_PFAD = "/v2/calls";
const AKTION = /^\/v2\/calls\/cc_(callee|el)_(.+)\/actions\/([a-z_]+)$/;
const VORSPANN_PFAD = "/voice/vorspann";
const BINDUNG_PFAD = "/webhooks/elevenlabs/init";
const INIT_TOKEN_KOPF = "x-hermes-init-token";
const BINDUNGS_KOPF = "X-Hermes-Call-Binding";
const BEFEHL_VORSATZ = "vorspann-";
const EL_ENDUNG = "-el";
const KONVERSATION_VORSATZ = "conv_";
const ED25519_ROHSCHLUESSEL_BYTES = 32;
const MS_JE_SEKUNDE = 1000;
let ereignisZaehler = 0;

function privaterSchluessel(wert) {
  if (!wert) return generateKeyPairSync("ed25519").privateKey;
  if (wert.includes("BEGIN")) return createPrivateKey(wert);
  return createPrivateKey({ key: Buffer.from(wert, "base64"), format: "der", type: "pkcs8" });
}

const oeffentlichBase64 = (privat) =>
  createPublicKey(privat).export({ format: "der", type: "spki" }).subarray(-ED25519_ROHSCHLUESSEL_BYTES).toString("base64");

const callControlId = (bein, callId) => `cc_${bein}_${callId}`;

function warteAufEl() {
  const zustand = {};
  zustand.versprechen = new Promise((fertig) => (zustand.fertig = fertig));
  return zustand;
}

export function erzeugeTelnyx(umgebung, elevenlabs) {
  const privat = privaterSchluessel(umgebung.ERSATZ_TELNYX_SCHLUESSEL);
  const oeffentlich = oeffentlichBase64(privat);
  const hermes = (umgebung.HERMES_ADRESSE ?? "").replace(/\/+$/, "");
  const anrufe = new Map();
  const timer = new Map();

  async function sendeEreignis(anruf, { bein, typ, status }) {
    const roh = JSON.stringify({
      data: { id: `evt-ersatz-${(ereignisZaehler += 1)}`, event_type: typ, payload: { call_control_id: callControlId(bein, anruf.callId), ...(status ? { status } : {}) } },
    });
    const zeit = String(Math.floor(Date.now() / MS_JE_SEKUNDE));
    const signatur = sign(null, Buffer.from(`${zeit}|${roh}`), privat).toString("base64");
    const kopf = { "content-type": "application/json", "telnyx-timestamp": zeit, "telnyx-signature-ed25519": signatur };
    const status_ = await sendeAnHermes(hermes, { pfad: anruf.webhookPfad, kopf, roh });
    if (status_ !== HTTP_OK) console.error(`[ersatz] Hermes lehnte ${typ} fuer ${anruf.callId} mit ${status_} ab`);
  }

  async function binde(anruf) {
    const roh = JSON.stringify({
      agent_id: umgebung.ELEVENLABS_AGENT_ID,
      conversation_id: anruf.konversation,
      called_number: anruf.von,
      sip_headers: { [BINDUNGS_KOPF]: anruf.token },
    });
    const status = await sendeAnHermes(hermes, {
      pfad: BINDUNG_PFAD,
      kopf: { "content-type": "application/json", [INIT_TOKEN_KOPF]: umgebung.ELEVENLABS_INIT_WEBHOOK_TOKEN ?? "" },
      roh,
    });
    if (status !== HTTP_OK) console.error(`[ersatz] Bindung fuer ${anruf.callId} mit ${status} abgelehnt`);
  }

  async function legeAuf(anruf, bein) {
    clearTimeout(timer.get(anruf.callId));
    elevenlabs.beende(anruf.konversation);
    if (anruf.aufgelegt.has(bein)) return;
    anruf.aufgelegt.add(bein);
    await sendeEreignis(anruf, { bein, typ: "call.hangup" });
  }

  async function nimmAn(anruf) {
    await sendeEreignis(anruf, { bein: "callee", typ: "call.answered" });
    await anruf.el.versprechen;
    await binde(anruf);
    elevenlabs.starteGespraech(anruf.konversation);
    await sendeEreignis(anruf, { bein: "callee", typ: "call.playback.ended", status: "completed" });
    await sendeEreignis(anruf, { bein: "el", typ: "call.answered" });
    timer.set(anruf.callId, setTimeout(() => legeAuf(anruf, "callee").catch(meldeFehler), elevenlabs.dauerMs));
  }

  const meldeFehler = (fehler) => console.error("[ersatz] telnyx:", fehler.message);

  function waehle(koerper, antwort) {
    const befehl = koerper.command_id ?? "";
    const el = befehl.endsWith(EL_ENDUNG);
    const callId = befehl.slice(BEFEHL_VORSATZ.length, el ? -EL_ENDUNG.length : undefined);
    const bekannt = anrufe.get(callId);
    if (el && bekannt) {
      bekannt.token = (koerper.custom_headers ?? []).find((kopf) => kopf.name === BINDUNGS_KOPF)?.value;
      bekannt.el.fertig();
    }
    if (!el) {
      const anruf = {
        callId,
        von: koerper.from,
        konversation: `${KONVERSATION_VORSATZ}${callId}`,
        webhookPfad: pfadMitAbfrage(koerper.webhook_url ?? `http://x${VORSPANN_PFAD}?callId=${callId}`),
        el: warteAufEl(),
        aufgelegt: new Set(),
      };
      anrufe.set(callId, anruf);
      nimmAn(anruf).catch(meldeFehler);
    }
    antworteJson(antwort, HTTP_OK, { data: { call_control_id: callControlId(el ? "el" : "callee", callId), result: "ok" } });
  }

  function steuere([, bein, callId, aktion], antwort) {
    const anruf = anrufe.get(callId);
    if (aktion === "hangup" && anruf) legeAuf(anruf, bein).catch(meldeFehler);
    antworteJson(antwort, HTTP_OK, { data: { result: "ok" } });
  }

  return {
    name: "telnyx",
    passt: (methode, pfad) => (methode === "GET" && pfad === SCHLUESSEL_PFAD) || (methode === "POST" && (pfad === WAHL_PFAD || AKTION.test(pfad))),
    behandle({ pfad, roh, antwort }) {
      if (pfad === SCHLUESSEL_PFAD) {
        antwort.writeHead(HTTP_OK, { "content-type": "text/plain" });
        return antwort.end(oeffentlich);
      }
      if (pfad === WAHL_PFAD) return waehle(jsonVon(roh), antwort);
      return steuere(AKTION.exec(pfad), antwort);
    },
  };
}
