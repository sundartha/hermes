import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";

import { antworteJson, HTTP_FEHLER, HTTP_OK, HTTP_UNGUELTIG, jsonVon, pfadMitAbfrage, sendeAnHermes, sendeAnHermesMitText } from "./hilfe.mjs";

const SCHLUESSEL_PFAD = "/ersatz/telnyx-schluessel";
const WAHL_PFAD = "/v2/calls";
const AKTION = /^\/v2\/calls\/cc_(callee|el)_(.+)\/actions\/([a-z_]+)$/;
const VORSPANN_PFAD = "/voice/vorspann";
const BINDUNG_PFAD = "/webhooks/elevenlabs/init";
const RUECKFRAGE_PFAD = "/webhooks/elevenlabs/consult";
const WERKZEUG_TOKEN_KOPF = "x-hermes-tool-token";
const RUECKFRAGE_FRAGE = "Passt Donnerstag um 10 Uhr?";
const PROZENT = 100;
const RUECKFRAGE_FRIST_MS = 600_000;
const HALB = 2;
const INIT_TOKEN_KOPF = "x-hermes-init-token";
const BINDUNGS_KOPF = "X-Hermes-Call-Binding";
const BEFEHL_VORSATZ = "vorspann-";
const EL_ENDUNG = "-el";
const KONVERSATION_VORSATZ = "conv_";
const EL_FRIST_FAKTOR = 2;
const EL_FRIST_ZUSCHLAG_MS = 5000;
const AKTIONEN = new Set(["hangup", "playback_start", "bridge"]);
const BEHALTEN_MS = 600_000;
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

async function warteBefristet(versprechen, fristMs) {
  let frist;
  const abgelaufen = new Promise((fertig) => (frist = setTimeout(() => fertig(false), fristMs)));
  const kam = await Promise.race([versprechen.then(() => true), abgelaufen]);
  clearTimeout(frist);
  return kam;
}

const bindungsToken = (koerper) => (koerper.custom_headers ?? []).find((kopf) => kopf.name === BINDUNGS_KOPF)?.value;

function neuerAnruf(callId, koerper) {
  return {
    callId,
    von: koerper.from,
    konversation: `${KONVERSATION_VORSATZ}${callId}`,
    webhookPfad: pfadMitAbfrage(koerper.webhook_url ?? `http://x${VORSPANN_PFAD}?callId=${callId}`),
    el: warteAufEl(),
    aufgelegt: new Set(),
  };
}

async function binde({ umgebung, hermes }, anruf) {
  const roh = JSON.stringify({
    agent_id: umgebung.ELEVENLABS_AGENT_ID,
    conversation_id: anruf.konversation,
    called_number: anruf.von,
    sip_headers: { [BINDUNGS_KOPF]: anruf.token },
  });
  const { status, text } = await sendeAnHermesMitText(hermes, {
    pfad: BINDUNG_PFAD,
    kopf: { "content-type": "application/json", [INIT_TOKEN_KOPF]: umgebung.ELEVENLABS_INIT_WEBHOOK_TOKEN ?? "" },
    roh,
  });
  if (status !== HTTP_OK) console.error(`[ersatz] Bindung fuer ${anruf.callId} mit ${status} abgelehnt`);
  return { ok: status === HTTP_OK, mandantenToken: jsonVon(text).dynamic_variables?.tenant_token };
}

async function stelleRueckfrage({ umgebung, hermes }, anruf, mandantenToken) {
  const roh = JSON.stringify({ conversation_id: anruf.konversation, question: RUECKFRAGE_FRAGE, tenant_token: mandantenToken });
  const kopf = { "content-type": "application/json", [WERKZEUG_TOKEN_KOPF]: umgebung.ELEVENLABS_TOOL_TOKEN ?? "" };
  const status = await sendeAnHermes(hermes, { pfad: RUECKFRAGE_PFAD, kopf, roh, fristMs: RUECKFRAGE_FRIST_MS });
  if (status !== HTTP_OK) console.error(`[ersatz] Hermes lehnte die Rueckfrage fuer ${anruf.callId} mit ${status} ab`);
}

function planeGespraech({ timer, anruf, dauerMs, legeAuf }, rueckfrage) {
  const haelfte = Math.floor(dauerMs / HALB);
  const melde = (fehler) => console.error("[ersatz] telnyx:", fehler.message);
  const beende = async (offen) => {
    try {
      await offen;
    } catch (fehler) {
      melde(fehler);
    }
    if (anruf.aufgelegt.size === 0) await legeAuf().catch(melde);
  };
  timer.set(
    anruf.callId,
    setTimeout(() => {
      const offen = rueckfrage?.().catch(melde);
      timer.set(anruf.callId, setTimeout(() => beende(offen), dauerMs - haelfte));
    }, haelfte),
  );
}

export function erzeugeTelnyx(umgebung, elevenlabs) {
  const privat = privaterSchluessel(umgebung.ERSATZ_TELNYX_SCHLUESSEL);
  const oeffentlich = oeffentlichBase64(privat);
  const hermes = (umgebung.HERMES_ADRESSE ?? "").replace(/\/+$/, "");
  const elFristMs = elevenlabs.dauerMs * EL_FRIST_FAKTOR + EL_FRIST_ZUSCHLAG_MS;
  const rueckfrageAnteil = Number(umgebung.ERSATZ_RUECKFRAGE_ANTEIL ?? 0);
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

  function vergiss(anruf) {
    clearTimeout(timer.get(anruf.callId));
    timer.delete(anruf.callId);
    setTimeout(() => anrufe.delete(anruf.callId), BEHALTEN_MS).unref();
  }

  async function legeAuf(anruf, bein) {
    clearTimeout(timer.get(anruf.callId));
    elevenlabs.beende(anruf.konversation);
    anruf.el.fertig();
    if (anruf.aufgelegt.has(bein)) return;
    anruf.aufgelegt.add(bein);
    vergiss(anruf);
    await sendeEreignis(anruf, { bein, typ: "call.hangup" });
  }

  async function nimmAn(anruf) {
    const abgebrochen = () => anruf.aufgelegt.size > 0;
    await sendeEreignis(anruf, { bein: "callee", typ: "call.answered" });
    if (abgebrochen()) return;
    if (!(await warteBefristet(anruf.el.versprechen, elFristMs))) return legeAuf(anruf, "callee");
    if (abgebrochen()) return;
    elevenlabs.starteGespraech(anruf.konversation);
    const bindung = await binde({ umgebung, hermes }, anruf);
    if (!bindung.ok) {
      elevenlabs.verwirf(anruf.konversation);
      return legeAuf(anruf, "callee");
    }
    if (abgebrochen()) return;
    await sendeEreignis(anruf, { bein: "callee", typ: "call.playback.ended", status: "completed" });
    if (abgebrochen()) return;
    await sendeEreignis(anruf, { bein: "el", typ: "call.answered" });
    if (abgebrochen()) return;
    const mitRueckfrage = Math.random() * PROZENT < rueckfrageAnteil;
    planeGespraech({ timer, anruf, dauerMs: elevenlabs.dauerFuerGespraech(), legeAuf: () => legeAuf(anruf, "callee") }, mitRueckfrage ? () => stelleRueckfrage({ umgebung, hermes }, anruf, bindung.mandantenToken) : undefined);
  }

  const meldeFehler = (fehler) => console.error("[ersatz] telnyx:", fehler.message);

  function brichAb(anruf, fehler) {
    meldeFehler(fehler);
    legeAuf(anruf, "callee").catch(meldeFehler);
  }

  function waehle(koerper, antwort) {
    const befehl = String(koerper.command_id ?? "");
    if (!befehl) return antworteJson(antwort, HTTP_UNGUELTIG, { errors: [{ title: "command_id fehlt" }] });
    const el = befehl.endsWith(EL_ENDUNG);
    const callId = befehl.slice(BEFEHL_VORSATZ.length, el ? -EL_ENDUNG.length : undefined);
    const bekannt = anrufe.get(callId);
    if (el && bekannt) {
      bekannt.token = bindungsToken(koerper);
      bekannt.el.fertig();
    }
    if (!el && !bekannt) {
      const anruf = neuerAnruf(callId, koerper);
      anrufe.set(callId, anruf);
      nimmAn(anruf).catch((fehler) => brichAb(anruf, fehler));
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
    fehler: (antwort) => antworteJson(antwort, HTTP_FEHLER, { errors: [{ code: "ersatz", title: "Ersatz: erfundener Fehler" }] }),
    passt: (methode, pfad) => (methode === "GET" && pfad === SCHLUESSEL_PFAD) || (methode === "POST" && (pfad === WAHL_PFAD || AKTION.test(pfad))),
    behandle({ pfad, roh, antwort, nichtUmgesetzt }) {
      if (pfad === SCHLUESSEL_PFAD) {
        antwort.writeHead(HTTP_OK, { "content-type": "text/plain" });
        return antwort.end(oeffentlich);
      }
      if (pfad === WAHL_PFAD) return waehle(jsonVon(roh), antwort);
      const treffer = AKTION.exec(pfad);
      if (!AKTIONEN.has(treffer[3])) return nichtUmgesetzt();
      return steuere(treffer, antwort);
    },
  };
}
