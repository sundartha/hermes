import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { warteBis } from "../pg-helpers.js";
import { antwortVon, beschreibeBefunde, ladeFassung, pruefeAntwort } from "./anbieter-pruefung.js";
import {
  antworteMit,
  starteEmpfaenger,
  starteErsatz,
  waehleAngerufenen,
  waehleElBein,
  ZUGANGS_KOPF,
} from "./ersatz-starten.js";

const ZEITGRENZE_MS = 60_000;
const HTTP_OK = 200;
const HTTP_NICHT_GEFUNDEN = 404;
const HTTP_NICHT_VERARBEITBAR = 422;
const LAUFENDES_GESPRAECH_MS = 600_000;
const AGENT_ID = "agent_ersatz_leitungsabfrage";
const VON = "+4930555000304";
const ZIEL = "+4915112340782";
const BINDUNGS_TOKEN = "bindung-ersatz-leitungsabfrage";
const TEXML_KONTO = "acct_ersatz_leitungsabfrage";
const VORSPANN_PFAD = "/voice/vorspann";
const EINGANG_PFAD = "/voice/incoming";
const EL_BEIN_PFAD = "/voice/el-bein";
const STATUS_PFAD = "/voice/status";
const INIT_PFAD = "/webhooks/elevenlabs/init";
const LEITUNG_VORLAGE = "/v2/calls/{call_control_id}";
const TEXML_VORLAGE = "/v2/texml/Accounts/{account_sid}/Calls/{call_sid}";
const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|\+00:00)$/;
const TEXML_ZEIT = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} \+0000$/;

const TEXML_MIT_AGENT =
  `<Response><Dial><Sip statusCallback="https://hermes.invalid${EL_BEIN_PFAD}" statusCallbackEvent="answered">` +
  `sip:${VON}@sip.rtc.elevenlabs.io?X-Hermes-Call-Binding=${BINDUNGS_TOKEN}</Sip></Dial></Response>`;

const FASSUNG = ladeFassung("telnyx");
const angerufener = (callId) => `cc_callee_${callId}`;
const elevenLabs = (callId) => `cc_el_${callId}`;

function antworteTexml(antwort) {
  antwort.writeHead(HTTP_OK, { "content-type": "text/xml" });
  antwort.end(TEXML_MIT_AGENT);
}

async function starteWelt(t, { vorBindung, vorAntwort } = {}) {
  const hermes = await starteEmpfaenger(t, async (meldung, antwort) => {
    if (meldung.pfad === EINGANG_PFAD) return antworteTexml(antwort);
    if (meldung.pfad === INIT_PFAD) await vorBindung;
    await vorAntwort?.(meldung);
    return antworteMit(antwort, HTTP_OK);
  });
  const ersatz = await starteErsatz(t, {
    HERMES_ADRESSE: hermes.url,
    ELEVENLABS_AGENT_ID: AGENT_ID,
    ERSATZ_GESPRAECH_MS: String(LAUFENDES_GESPRAECH_MS),
  });
  return { t, hermes, ersatz };
}

const warteAufMeldung = ({ t, hermes }, passt) =>
  warteBis(t, { quellen: [hermes.quelle] }, () => hermes.meldungen().find(passt));
const warteAufAbheben = (welt, kennung) =>
  warteAufMeldung(welt, ({ ereignis, bein }) => ereignis === "call.answered" && bein === kennung);

const waehleBeideLeitungen = async ({ ersatz }, callId) => [
  await waehleAngerufenen(ersatz, { callId, von: VON, ziel: ZIEL }),
  await waehleElBein(ersatz, { callId, von: VON, agentId: AGENT_ID, token: BINDUNGS_TOKEN }),
];

async function frage(ersatz, { vorlage, pfad }) {
  const antwort = await antwortVon(await ersatz.hole(pfad, { headers: ZUGANGS_KOPF }));
  return { ...antwort, vorlage, pfad };
}
const frageLeitung = (ersatz, kennung) =>
  frage(ersatz, {
    vorlage: LEITUNG_VORLAGE,
    pfad: LEITUNG_VORLAGE.replace("{call_control_id}", kennung),
  });
const texmlPfad = (sid) =>
  TEXML_VORLAGE.replace("{account_sid}", TEXML_KONTO).replace("{call_sid}", sid);
const frageTexml = (ersatz, sid) =>
  frage(ersatz, { vorlage: TEXML_VORLAGE, pfad: texmlPfad(sid) });

function koerperWieTelnyx(antwort, status, fall) {
  assert.equal(
    antwort.status,
    status,
    `${fall}: GET ${antwort.pfad} antwortet ${status}, bekam ${antwort.status} ${antwort.text}`,
  );
  const befunde = pruefeAntwort({ fassung: FASSUNG, methode: "GET", ...antwort });
  assert.deepEqual(befunde, [], `${fall}: wie bei Telnyx beschrieben\n${beschreibeBefunde(befunde)}`);
  return JSON.parse(antwort.text);
}

function erwarteOhneEnde(antwort, lebt, fall) {
  const { data } = koerperWieTelnyx(antwort, HTTP_OK, fall);
  assert.equal(data.is_alive, lebt, `${fall}: is_alive ist ${lebt}`);
  assert.equal("end_time" in data, false, `${fall}: ohne end_time, bekam ${antwort.text}`);
}

function erwarteBeendet(antwort, fall) {
  const { data } = koerperWieTelnyx(antwort, HTTP_OK, fall);
  assert.equal(data.is_alive, false, `${fall}: is_alive ist false`);
  assert.match(data.end_time ?? "", ISO_8601, `${fall}: end_time in ISO 8601`);
}

function erwarteTexmlBeendet(antwort, fall) {
  const koerper = koerperWieTelnyx(antwort, HTTP_OK, fall);
  assert.equal(koerper.status, "completed", `${fall}: status ist completed`);
  assert.match(koerper.end_time ?? "", TEXML_ZEIT, `${fall}: end_time im TeXML-Format von Telnyx`);
}

async function sendeMitErfolg(ersatz, pfad, { methode = "POST", kopf = ZUGANGS_KOPF, koerper } = {}) {
  const antwort = await ersatz.hole(pfad, { method: methode, headers: kopf, body: koerper });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `${methode} ${pfad} antwortet 200, bekam ${text}`);
  return JSON.parse(text);
}

async function starteEingehenden({ ersatz }) {
  const koerper = JSON.stringify({ from: ZIEL, to: VON });
  const { data } = await sendeMitErfolg(ersatz, "/ersatz/eingehend", { koerper });
  return data.call_sid;
}

test(
  "ERSATZ-LEITUNG-1: GET /v2/calls/{id} nennt eine gewählte Leitung erst nach dem Abheben lebend und nach dem Auflegen beendet mit end_time",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const bindung = Promise.withResolvers();
    const welt = await starteWelt(t, { vorBindung: bindung.promise });
    const { ersatz } = welt;
    try {
      await waehleBeideLeitungen(welt, "a");
      await warteAufMeldung(welt, ({ pfad }) => pfad === INIT_PFAD);
      erwarteOhneEnde(await frageLeitung(ersatz, angerufener("a")), true, "abgehoben");
      erwarteOhneEnde(await frageLeitung(ersatz, elevenLabs("a")), false, "noch nicht abgehoben");
    } finally {
      bindung.resolve();
    }
    await warteAufAbheben(welt, elevenLabs("a"));
    erwarteOhneEnde(await frageLeitung(ersatz, elevenLabs("a")), true, "danach abgehoben");

    await sendeMitErfolg(ersatz, `/v2/calls/${angerufener("a")}/actions/hangup`, { koerper: "{}" });
    erwarteBeendet(await frageLeitung(ersatz, angerufener("a")), "aufgelegt");
    erwarteOhneEnde(await frageLeitung(ersatz, elevenLabs("a")), true, "andere Leitung läuft weiter");
  },
);

test(
  "ERSATZ-LEITUNG-1b: GET /v2/calls/{id} antwortet für eine nie gewählte oder fremde Leitung 422 mit 90015",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const welt = await starteWelt(t);
    await waehleAngerufenen(welt.ersatz, { callId: "a", von: VON, ziel: ZIEL });
    for (const kennung of [angerufener("nie"), elevenLabs("a"), "fremd"]) {
      const antwort = await frageLeitung(welt.ersatz, kennung);
      const { errors } = koerperWieTelnyx(antwort, HTTP_NICHT_VERARBEITBAR, kennung);
      assert.equal(errors[0].code, "90015", `${kennung}: Code für eine unbekannte Leitung`);
    }
  },
);

test(
  "ERSATZ-LEITUNG-2: die Antwort auf POST /v2/calls nennt beide Leitungen noch nicht lebend, wie Telnyx direkt nach der Wahl",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const antworten = await waehleBeideLeitungen(await starteWelt(t), "a");
    assert.deepEqual(
      antworten.map(({ data }) => [data.call_control_id, data.is_alive]),
      [
        [angerufener("a"), false],
        [elevenLabs("a"), false],
      ],
    );
  },
);

test(
  "ERSATZ-LEITUNG-3: fragt Hermes nach, bevor es eine Meldung beantwortet, passt der Stand schon zur Meldung: abgehoben lebt, aufgelegt und Endstatus sind beendet mit end_time",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const staende = new Map();
    const quelle = new EventEmitter();
    const ziel = {};
    const merke = (schluessel, antwort) => {
      staende.set(schluessel, antwort);
      quelle.emit("aenderung", "stand");
    };
    const welt = await starteWelt(t, {
      vorAntwort: async ({ pfad, ereignis, bein, formular }) => {
        if (pfad === VORSPANN_PFAD && ereignis !== "call.playback.ended")
          merke(`${ereignis} ${bein}`, await frageLeitung(ziel.ersatz, bein));
        if (pfad === STATUS_PFAD)
          merke(formular.CallSid, await frageTexml(ziel.ersatz, formular.CallSid));
      },
    });
    ziel.ersatz = welt.ersatz;
    const standBei = (schluessel) => warteBis(t, { quellen: [quelle] }, () => staende.get(schluessel));

    await waehleBeideLeitungen(welt, "a");
    for (const kennung of [angerufener("a"), elevenLabs("a")]) {
      const schluessel = `call.answered ${kennung}`;
      erwarteOhneEnde(await standBei(schluessel), true, schluessel);
    }
    await sendeMitErfolg(welt.ersatz, "/v1/convai/conversations/conv_a", {
      methode: "DELETE",
      kopf: { "xi-api-key": ERSATZ_ZUGANG_TESTWERT },
    });
    for (const kennung of [angerufener("a"), elevenLabs("a")]) {
      const schluessel = `call.hangup ${kennung}`;
      erwarteBeendet(await standBei(schluessel), schluessel);
    }

    const sid = await starteEingehenden(welt);
    await warteAufMeldung(welt, ({ pfad, daten }) => pfad === INIT_PFAD && daten.conversation_id.endsWith(sid));
    await sendeMitErfolg(welt.ersatz, texmlPfad(sid), { koerper: new URLSearchParams({ Status: "completed" }) });
    erwarteTexmlBeendet(await standBei(sid), `Endstatus an ${STATUS_PFAD}`);
  },
);

test(
  "ERSATZ-LEITUNG-4: GET auf den TeXML-Anruf nennt einen laufenden Anruf in-progress, einen beendeten completed mit end_time im TeXML-Format und antwortet für einen unbekannten 404",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const welt = await starteWelt(t);
    const sid = await starteEingehenden(welt);
    await warteAufMeldung(welt, ({ pfad }) => pfad === INIT_PFAD);
    const laufend = koerperWieTelnyx(await frageTexml(welt.ersatz, sid), HTTP_OK, "laufend");
    assert.equal(laufend.status, "in-progress", "laufend: status ist in-progress");
    assert.equal("end_time" in laufend, false, "laufend: ohne end_time");

    await sendeMitErfolg(welt.ersatz, texmlPfad(sid), { koerper: new URLSearchParams({ Status: "completed" }) });
    await warteAufMeldung(welt, ({ pfad }) => pfad === STATUS_PFAD);
    erwarteTexmlBeendet(await frageTexml(welt.ersatz, sid), "beendet");

    const unbekannt = await frageTexml(welt.ersatz, "CAnie");
    const { errors } = koerperWieTelnyx(unbekannt, HTTP_NICHT_GEFUNDEN, "unbekannt");
    assert.ok(errors[0].detail, "unbekannt: errors[0].detail nennt den Grund");
  },
);
