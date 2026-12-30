import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign } from "node:crypto";

import { erzeugeEingehend } from "./eingehend.mjs";
import { erzeugeElevenlabsWaehlt, leitungsangaben } from "./elevenlabs-waehlt.mjs";
import { antworteJson, hermesAdresse, HTTP_FEHLER, HTTP_NICHT_GEFUNDEN, HTTP_NICHT_VERARBEITBAR, HTTP_OK, HTTP_UNGUELTIG, HTTP_ZU_VIELE, jsonVon, musterVon, pfadMitAbfrage, sendeAnHermes, sendeAnHermesMitText, stelleZu, weg } from "./hilfe.mjs";
import { PREISLISTE_PFAD, TARIFE_PFAD, zeigePreisliste, zeigeTarife } from "./telnyx-preisliste.mjs";
import { erzeugeNummern } from "./telnyx-nummern.mjs";

const SCHLUESSEL_PFAD = "/ersatz/telnyx-schluessel";
const WAHL_PFAD = "/v2/calls";
const EINGEHEND_PFAD = "/ersatz/eingehend";
const LEITUNG_VORLAGE = "/v2/calls/{call_control_id}";
const LEITUNG_MUSTER = musterVon(LEITUNG_VORLAGE);
const TEXML_VORLAGE = "/v2/texml/Accounts/{account_sid}/Calls/{call_sid}";
const TEXML_MUSTER = musterVon(TEXML_VORLAGE);
const AKTION = /^\/v2\/calls\/cc_(?:callee|el)_[^/]+\/actions\/[a-z_]+$/;
const AUFLEGEN = /^\/v2\/calls\/([^/]+)\/actions\/hangup$/;
const LEITUNG = /^cc_(callee|el)_(.+)$/;
const BEREITS_BEENDET = Object.freeze({ code: "90018", title: "Call has already ended" });
const UNBEKANNTE_KENNUNG = Object.freeze({ code: "90015", title: "Invalid Call Control ID" });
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
const AKTIONEN = Object.freeze(["hangup", "playback_start", "bridge"]);
const BEHALTEN_MS = 600_000;
const ED25519_ROHSCHLUESSEL_BYTES = 32;
const MS_JE_SEKUNDE = 1000;
const KOSTEN_USD = Object.freeze({ callee: "0.0421", el: "0.0012" });

function privaterSchluessel(wert) {
  if (!wert) return generateKeyPairSync("ed25519").privateKey;
  if (wert.includes("BEGIN")) return createPrivateKey(wert);
  return createPrivateKey({ key: Buffer.from(wert, "base64"), format: "der", type: "pkcs8" });
}

const oeffentlichBase64 = (privat) =>
  createPublicKey(privat).export({ format: "der", type: "spki" }).subarray(-ED25519_ROHSCHLUESSEL_BYTES).toString("base64");

function erzeugeSender(privat, hermes) {
  return async (pfad, roh, contentType = "application/json") => {
    const zeit = String(Math.floor(Date.now() / MS_JE_SEKUNDE));
    const signatur = sign(null, Buffer.from(`${zeit}|${roh}`), privat).toString("base64");
    const kopf = { "content-type": contentType, "telnyx-timestamp": zeit, "telnyx-signature-ed25519": signatur };
    return sendeAnHermesMitText(hermes, { pfad, kopf, roh });
  };
}

async function sendeAnrufEreignis(sendeSigniert, anruf, { bein, typ, angaben = {} }) {
  const roh = JSON.stringify({
    data: { id: randomUUID(), event_type: typ, payload: { call_control_id: callControlId(bein, anruf.callId), ...leitungsangaben(anruf, typ), ...angaben } },
  });
  const { status: antwortStatus } = await stelleZu(() => sendeSigniert(anruf.webhookPfade[bein] ?? anruf.webhookPfade.callee, roh));
  if (antwortStatus !== HTTP_OK) console.error(`[ersatz] Hermes lehnte ${typ} fuer ${anruf.callId} mit ${antwortStatus} ab`);
}

const kostenAngaben = (betrag) => ({
  status: "success",
  total_cost: betrag,
  cost_parts: [{ call_part: "sip-trunking", cost: betrag, currency: "USD" }],
});

function zeigeSchluessel(antwort, oeffentlich) {
  antwort.writeHead(HTTP_OK, { "content-type": "text/plain" });
  antwort.end(oeffentlich);
}

const beendetTexml = (formular) => formular.Status === "completed";

const istAuflegebefehl = ({ methode, pfad, roh }) =>
  methode === "POST" && (AUFLEGEN.test(pfad) || (TEXML_MUSTER.test(pfad) && beendetTexml(Object.fromEntries(new URLSearchParams(roh)))));

function erfindeFehler(gescheitertesAuflegen, anfrage, antwort) {
  if (istAuflegebefehl(anfrage)) gescheitertesAuflegen.zaehle();
  return antworteJson(antwort, HTTP_FEHLER, { errors: [{ code: "ersatz", title: "Ersatz: erfundener Fehler" }] });
}

function aktualisiereTexml(eingehend, { konto, sid, roh }, antwort) {
  const formular = Object.fromEntries(new URLSearchParams(roh));
  eingehend.aktualisiere(sid, formular);
  return antworteJson(antwort, HTTP_OK, { account_sid: konto, sid, status: beendetTexml(formular) ? "completed" : "in-progress" });
}

const texmlZeit = (ms) => new Date(ms).toUTCString().replace("GMT", "+0000");

function zeigeTexml(eingehend, { konto, sid }, antwort) {
  const anruf = eingehend.finde(sid);
  if (!anruf) return antworteJson(antwort, HTTP_NICHT_GEFUNDEN, { errors: [{ detail: "Call not found" }] });
  const stand = anruf.beendetUm ? { status: "completed", end_time: texmlZeit(anruf.beendetUm) } : { status: "in-progress" };
  return antworteJson(antwort, HTTP_OK, { account_sid: konto, sid, ...stand });
}

function meldeEingehend(eingehend, roh, antwort) {
  const { from, to } = jsonVon(roh);
  if (typeof from !== "string" || typeof to !== "string" || !from || !to) return antworteJson(antwort, HTTP_UNGUELTIG, { errors: [{ title: "from und to fehlen" }] });
  const sid = eingehend.starte({ from, to });
  if (!sid) return antworteJson(antwort, HTTP_ZU_VIELE, { errors: [{ title: "Ersatz: zu viele Anrufe" }] });
  return antworteJson(antwort, HTTP_OK, { data: { call_sid: sid } });
}

const nummern = erzeugeNummern();

const callControlId = (bein, callId) => `cc_${bein}_${callId}`;

const leitungsDaten = (bein, callId, stand) => ({
  call_control_id: callControlId(bein, callId),
  call_leg_id: `leg_${bein}_${callId}`,
  call_session_id: `sess_${callId}`,
  record_type: "call",
  ...stand,
});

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

function neuerAnruf({ callId, koerper, dauerMs, leitung }) {
  return {
    callId,
    dauerMs,
    leitung,
    von: koerper.from,
    konversation: `${KONVERSATION_VORSATZ}${callId}`,
    webhookPfade: { callee: pfadMitAbfrage(koerper.webhook_url ?? `http://x${VORSPANN_PFAD}?callId=${callId}`) },
    el: warteAufEl(),
    gewaehlt: new Set(["callee"]),
    abgehoben: new Set(),
    aufgelegt: new Map(),
  };
}

function ergaenzeElBein(anruf, koerper) {
  Object.assign(anruf, { token: bindungsToken(koerper) });
  if (koerper.webhook_url) Object.assign(anruf.webhookPfade, { el: pfadMitAbfrage(koerper.webhook_url) });
  anruf.gewaehlt.add("el");
  anruf.el.fertig();
}

const laeuftNoch = (anruf) => [...anruf.gewaehlt].some((bein) => !anruf.aufgelegt.has(bein));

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
  return { ok: status === HTTP_OK, variablen: jsonVon(text).dynamic_variables };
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

const eigeneWege = [
  weg("GET", SCHLUESSEL_PFAD),
  weg("POST", EINGEHEND_PFAD),
  weg("GET", TARIFE_PFAD),
  weg("GET", PREISLISTE_PFAD),
  weg("GET", TEXML_VORLAGE),
  weg("POST", TEXML_VORLAGE),
  weg("POST", WAHL_PFAD),
  weg("GET", LEITUNG_VORLAGE),
  ...AKTIONEN.map((aktion) => weg("POST", `/v2/calls/{call_control_id}/actions/${aktion}`)),
];

const meldeFehler = (fehler) => console.error("[ersatz] telnyx:", fehler.message);

function findeLeitung(anrufe, kennung) {
  const [, bein, callId] = LEITUNG.exec(kennung) ?? [];
  const anruf = anrufe.get(callId);
  return anruf?.gewaehlt.has(bein) ? { anruf, bein } : null;
}

const meldeUnbekannt = (antwort) => antworteJson(antwort, HTTP_NICHT_VERARBEITBAR, { errors: [UNBEKANNTE_KENNUNG] });

function zeigeLeitung(anrufe, kennung, antwort) {
  const leitung = findeLeitung(anrufe, kennung);
  if (!leitung) return meldeUnbekannt(antwort);
  const { anruf, bein } = leitung;
  const beendetUm = anruf.aufgelegt.get(bein);
  const stand = beendetUm ? { is_alive: false, end_time: new Date(beendetUm).toISOString() } : { is_alive: anruf.abgehoben.has(bein) };
  return antworteJson(antwort, HTTP_OK, { data: leitungsDaten(bein, anruf.callId, stand) });
}

function beantworteAuflegen({ anrufe, legeAuf }, kennung, antwort) {
  const leitung = findeLeitung(anrufe, kennung);
  if (!leitung) return meldeUnbekannt(antwort);
  const { anruf, bein } = leitung;
  if (anruf.aufgelegt.has(bein)) return antworteJson(antwort, HTTP_NICHT_VERARBEITBAR, { errors: [BEREITS_BEENDET] });
  legeAuf(anruf, bein).catch(meldeFehler);
  return antworteJson(antwort, HTTP_OK, { data: { result: "ok" } });
}

const festeWegeVon = ({ umgebung, oeffentlich, eingehend, waehle }) =>
  new Map([
    [SCHLUESSEL_PFAD, ({ antwort }) => zeigeSchluessel(antwort, oeffentlich)],
    [EINGEHEND_PFAD, ({ roh, antwort }) => meldeEingehend(eingehend, roh, antwort)],
    [TARIFE_PFAD, ({ anfrage, antwort }) => zeigeTarife(antwort, umgebung.ERSATZ_ADRESSE ?? `http://${anfrage.headers.host}`)],
    [PREISLISTE_PFAD, ({ antwort }) => zeigePreisliste(antwort)],
    [WAHL_PFAD, ({ roh, antwort }) => waehle(jsonVon(roh), antwort)],
  ]);

function hermesFuerAnrufe(umgebung) {
  const hermes = hermesAdresse(umgebung);
  if (!hermes) console.warn("[ersatz] ohne HERMES_ADRESSE spielt der Ersatz keine Anrufe durch");
  else if (!umgebung.TELNYX_SIP_TRUNK_CONNECTION_ID) console.warn("[ersatz] ohne TELNYX_SIP_TRUNK_CONNECTION_ID ordnet Hermes Anrufe, die ElevenLabs waehlt, keiner Leitung zu");
  return hermes;
}

const erzeugeBeendigung = ({ anrufe, eingehend, legeAuf }) => (konversation) => {
  const anruf = [...anrufe.values()].find((kandidat) => kandidat.konversation === konversation);
  if (!anruf) return eingehend.beendeKonversation(konversation);
  for (const bein of ["el", "callee"].filter((kandidat) => anruf.gewaehlt.has(kandidat))) legeAuf(anruf, bein).catch(meldeFehler);
  return undefined;
};

export function erzeugeTelnyx(umgebung, { elevenlabs, werte, gescheitertesAuflegen }) {
  const privat = privaterSchluessel(umgebung.ERSATZ_TELNYX_SCHLUESSEL);
  const oeffentlich = oeffentlichBase64(privat);
  const hermes = hermesFuerAnrufe(umgebung);
  const anrufe = new Map();
  const timer = new Map();

  const sendeSigniert = erzeugeSender(privat, hermes);
  const eingehend = erzeugeEingehend({ umgebung, hermes, elevenlabs, sendeSigniert });

  const sendeEreignis = async (anruf, ereignis) => {
    if (hermes) await sendeAnrufEreignis(sendeSigniert, anruf, ereignis);
  };

  function vergiss(anruf) {
    clearTimeout(timer.get(anruf.callId));
    timer.delete(anruf.callId);
    setTimeout(() => laeuftNoch(anruf) || anrufe.delete(anruf.callId), BEHALTEN_MS).unref();
  }

  async function legeAuf(anruf, bein) {
    clearTimeout(timer.get(anruf.callId));
    elevenlabs.beende(anruf.konversation);
    anruf.el.fertig();
    if (anruf.aufgelegt.has(bein)) return;
    anruf.aufgelegt.set(bein, Date.now());
    vergiss(anruf);
    await sendeEreignis(anruf, { bein, typ: "call.hangup" }).catch(meldeFehler);
    elevenlabs.meldeGespraech(anruf.konversation);
    await sendeEreignis(anruf, { bein, typ: "call.cost", angaben: kostenAngaben(KOSTEN_USD[bein]) });
  }

  async function hebeAb(anruf, bein) {
    anruf.abgehoben.add(bein);
    await sendeEreignis(anruf, { bein, typ: "call.answered" });
  }

  function fuehreGespraech(anruf, mandantenToken) {
    const mitRueckfrage = Math.random() * PROZENT < werte.rueckfrageAnteil;
    planeGespraech({ timer, anruf, dauerMs: anruf.dauerMs, legeAuf: () => legeAuf(anruf, "callee") }, mitRueckfrage ? () => stelleRueckfrage({ umgebung, hermes }, anruf, mandantenToken) : undefined);
  }

  async function nimmAn(anruf) {
    const elFristMs = werte.gespraechMs * EL_FRIST_FAKTOR + EL_FRIST_ZUSCHLAG_MS;
    const abgebrochen = () => anruf.aufgelegt.size > 0;
    await hebeAb(anruf, "callee");
    if (abgebrochen()) return;
    if (!(await warteBefristet(anruf.el.versprechen, elFristMs))) return legeAuf(anruf, "callee");
    if (abgebrochen()) return;
    elevenlabs.starteGespraech(anruf.konversation);
    const bindung = await binde({ umgebung, hermes }, anruf);
    if (!bindung.ok) {
      elevenlabs.verwirf(anruf.konversation);
      return legeAuf(anruf, "callee");
    }
    elevenlabs.setzeVariablen(anruf.konversation, bindung.variablen);
    if (abgebrochen()) return;
    await sendeEreignis(anruf, { bein: "callee", typ: "call.playback.ended", angaben: { status: "completed" } });
    if (abgebrochen()) return;
    await hebeAb(anruf, "el");
    if (abgebrochen()) return;
    fuehreGespraech(anruf, bindung.variablen?.tenant_token);
  }

  function brichAb(anruf, fehler) {
    meldeFehler(fehler);
    legeAuf(anruf, "callee").catch(meldeFehler);
  }

  function nimmAuf({ callId, koerper, leitung, ablauf }) {
    const anruf = neuerAnruf({ callId, koerper, leitung, dauerMs: elevenlabs.dauerFuerGespraech(koerper.to) });
    anrufe.set(callId, anruf);
    if (hermes) ablauf(anruf).catch((fehler) => brichAb(anruf, fehler));
    return anruf;
  }

  function waehle(koerper, antwort) {
    const befehl = String(koerper.command_id ?? "");
    if (!befehl) return antworteJson(antwort, HTTP_UNGUELTIG, { errors: [{ title: "command_id fehlt" }] });
    const el = befehl.endsWith(EL_ENDUNG);
    const callId = befehl.slice(BEFEHL_VORSATZ.length, el ? -EL_ENDUNG.length : undefined);
    const bekannt = anrufe.get(callId);
    if (el && bekannt) ergaenzeElBein(bekannt, koerper);
    if (!el && !bekannt) nimmAuf({ callId, koerper, ablauf: nimmAn });
    antworteJson(antwort, HTTP_OK, { data: leitungsDaten(el ? "el" : "callee", callId, { is_alive: false }) });
  }

  elevenlabs.beiBeendigung(erzeugeBeendigung({ anrufe, eingehend, legeAuf }));
  elevenlabs.beiAuftrag(erzeugeElevenlabsWaehlt({ verbindung: umgebung.TELNYX_SIP_TRUNK_CONNECTION_ID, elevenlabs, nimmAuf, sendeEreignis, hebeAb, fuehreGespraech }));

  const festeWege = festeWegeVon({ umgebung, oeffentlich, eingehend, waehle });

  return {
    name: "telnyx",
    fehler: (antwort, anfrage) => erfindeFehler(gescheitertesAuflegen, anfrage, antwort),
    zugang: (methode, pfad) => (pfad.startsWith("/v2/") || pfad === EINGEHEND_PFAD ? "bearer" : null),
    wege: eigeneWege.concat(nummern.wege),
    behandle({ methode, pfad, anfrage, roh, antwort, nichtUmgesetzt }) {
      const fester = festeWege.get(pfad);
      if (fester) return fester({ anfrage, roh, antwort });
      const texml = TEXML_MUSTER.exec(pfad);
      if (texml) return (methode === "GET" ? zeigeTexml : aktualisiereTexml)(eingehend, { konto: texml[1], sid: texml[2], roh }, antwort);
      if (!pfad.startsWith(`${WAHL_PFAD}/`)) return nummern.behandle({ methode, pfad, abfrage: new URL(anfrage.url, "http://ersatz").searchParams, roh, antwort });
      const abgefragt = LEITUNG_MUSTER.exec(pfad);
      if (abgefragt) return zeigeLeitung(anrufe, abgefragt[1], antwort);
      const aufzulegen = AUFLEGEN.exec(pfad);
      if (aufzulegen) return beantworteAuflegen({ anrufe, legeAuf }, aufzulegen[1], antwort);
      return AKTION.test(pfad) ? antworteJson(antwort, HTTP_OK, { data: { result: "ok" } }) : nichtUmgesetzt();
    },
  };
}
