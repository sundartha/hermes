import assert from "node:assert/strict";
import test from "node:test";

import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { EL_INBOUND_ACCESS_BOOT_ENV } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import {
  antwortVon,
  beschreibeBefunde,
  findeOperation,
  ladeFassung,
  pruefeAntwort,
  pruefeWert,
  TELNYX_PORTAL,
} from "./anbieter-pruefung.js";
import { warteAufMeldungen } from "./auf-meldungen-warten.js";
import { antworteMit, starteEmpfaenger, starteErsatz, ZUGANGS_KOPF } from "./ersatz-starten.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const PFADE_PFAD = "/ersatz/pfade";
const EINGEHEND_PFAD = "/ersatz/eingehend";
const VORSPANN_PFAD = "/voice/vorspann";
const EINGANG_PFAD = "/voice/incoming";
const EL_BEIN_PFAD = "/voice/el-bein";
const STATUS_PFAD = "/voice/status";
const RUECKFALL_PFAD = "/voice/el-rueckfall";
const UMLEITUNG_PFAD = "/voice/umleitung";
const INIT_PFAD = "/webhooks/elevenlabs/init";
const RUECKFRAGE_PFAD = "/webhooks/elevenlabs/consult";
const GESPRAECHE_PFAD = "/v1/convai/conversations";
const NUMMERN_PFAD = "/v1/convai/phone-numbers";
const GEHEIMNISSE_PFAD = "/v1/convai/secrets";
const AUFTRAG_PFAD = "/v1/convai/sip-trunk/outbound-call";
const VERBINDUNG = "verbindung_beschreibung";
const TEXML_KONTO = "acct_ersatz_beschreibung";
const AGENT_ID = "agent_ersatz_beschreibung";
const ANRUFER = "+4915112340791";
const ZIEL = "+4915112340792";
const MANDANTEN_NUMMER = "+4930555000391";
const EINGEHENDES_TOKEN = "bindung-beschreibung/1";
const OEFFENTLICHE_ADRESSE = "https://hermes-oeffentlich.example";
const LAUFENDES_GESPRAECH_MS = 600_000;
const INIT_TOKEN = EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN;
const SIP_BENUTZER = "hermes-sip-beschreibung";
const SIP_PASSWORT = "sip-passwort-beschreibung";
const KOSTENFORMULAR = `${STATUS_PFAD} mit CallbackSource=call-cost-events`;
const FORMULAR = "application/x-www-form-urlencoded";
const EL_KOPF = Object.freeze({ "xi-api-key": ERSATZ_ZUGANG_TESTWERT });
const INIT_ANTWORT = Object.freeze({
  type: "conversation_initiation_client_data",
  dynamic_variables: { call_id: "beschreibung" },
});

const TELNYX_EREIGNISSE = Object.freeze({
  "call.initiated": "callInitiated",
  "call.answered": "callAnswered",
  "call.hangup": "callHangup",
  "call.playback.ended": "callPlaybackEnded",
  "call.cost": "callCost",
});
const TEXML_MELDUNGEN = Object.freeze({
  [EL_BEIN_PFAD]: { webhook: "TexmlCallAnsweredWebhook", status: "in-progress" },
  [STATUS_PFAD]: { webhook: "TexmlCallCompletedWebhook", status: "completed" },
});
const UNGEPRUEFT = Object.freeze({
  [EINGANG_PFAD]:
    "TeXML-Abruf an /voice/incoming: die Telnyx-Beschreibung hat dafür kein Ereignisschema",
  [KOSTENFORMULAR]:
    "Kosten eines eingehenden Anrufs: die Telnyx-Beschreibung hat dafür kein Ereignisschema, Felder gemessen in #9956",
  [RUECKFALL_PFAD]: "TeXML-Abruf an die Umleitungsadresse aus <Redirect>: kein Ereignisschema",
  [UMLEITUNG_PFAD]: "TeXML-Abruf an die Umleitungsadresse aus Url: kein Ereignisschema",
  [INIT_PFAD]:
    "ElevenLabs /webhooks/elevenlabs/init: die ElevenLabs-Beschreibung hat keine Webhooks",
  [RUECKFRAGE_PFAD]:
    "ElevenLabs /webhooks/elevenlabs/consult: die ElevenLabs-Beschreibung hat keine Webhooks",
});

const XML_KOPF = '<?xml version="1.0" encoding="UTF-8"?>';
const sipAdresse = `sip:${MANDANTEN_NUMMER}@sip.rtc.elevenlabs.io:5060;transport=tcp?X-Hermes-Call-Binding=${encodeURIComponent(EINGEHENDES_TOKEN)}`;
const dialTexml = (callSid) =>
  `${XML_KOPF}<Response><Dial answerOnBridge="true" callerId="${MANDANTEN_NUMMER}" timeout="20" timeLimit="600">` +
  `<Sip username="iel-sip" password="iel-passwort" statusCallback="${OEFFENTLICHE_ADRESSE}${EL_BEIN_PFAD}?callId=${callSid}" statusCallbackEvent="answered">` +
  `${sipAdresse}</Sip></Dial>` +
  `<Redirect method="POST">${OEFFENTLICHE_ADRESSE}${RUECKFALL_PFAD}?callId=${callSid}</Redirect></Response>`;
const auflegenTexml = `${XML_KOPF}<Response><Hangup/></Response>`;

function antworteTexml(antwort, texml) {
  antwort.writeHead(HTTP_OK, { "content-type": "text/xml" });
  antwort.end(texml);
}

async function starteHermesAttrappe(t) {
  return starteEmpfaenger(t, (meldung, antwort) => {
    if (meldung.pfad === EINGANG_PFAD)
      return antworteTexml(antwort, dialTexml(meldung.formular?.CallSid));
    if (meldung.pfad === RUECKFALL_PFAD || meldung.pfad === UMLEITUNG_PFAD)
      return antworteTexml(antwort, auflegenTexml);
    if (meldung.pfad === INIT_PFAD) return antworteMit(antwort, HTTP_OK, INIT_ANTWORT);
    return antworteMit(antwort, HTTP_OK, {});
  });
}

async function starteMitAttrappe(t) {
  const hermes = await starteHermesAttrappe(t);
  const ersatz = await starteErsatz(
    t,
    {
      HERMES_ADRESSE: hermes.url,
      ELEVENLABS_AGENT_ID: AGENT_ID,
      ELEVENLABS_INIT_WEBHOOK_TOKEN: INIT_TOKEN,
      TELNYX_SIP_TRUNK_CONNECTION_ID: VERBINDUNG,
    },
    { gespraechMs: LAUFENDES_GESPRAECH_MS },
  );
  return { hermes, ersatz };
}

async function holePfade(ersatz) {
  const antwort = await ersatz.hole(PFADE_PFAD);
  assert.equal(antwort.status, HTTP_OK, `GET ${PFADE_PFAD} antwortet 200`);
  return antwort.json();
}

const ohneHilfswege = (eintrag) =>
  eintrag.vorlage !== "/status" && !eintrag.vorlage.startsWith("/ersatz/");
const schluesselVon = ({ methode, vorlage }) => `${methode} ${vorlage}`;

const json = (methode, koerper, kopf = ZUGANGS_KOPF) => ({
  method: methode,
  headers: { "content-type": "application/json", ...kopf },
  body: JSON.stringify(koerper),
});

async function jsonVonErsatz(antwortVersprechen, beschreibung) {
  const antwort = await antwortVersprechen;
  const text = await antwort.text();
  assert.equal(
    antwort.status,
    HTTP_OK,
    `${beschreibung} antwortet 200, war ${antwort.status}: ${text.slice(0, 200)}`,
  );
  return JSON.parse(text);
}

let anrufZaehler = 0;

async function waehle(ersatz) {
  anrufZaehler += 1;
  const callId = `beschreibung-${anrufZaehler}`;
  const koerper = await jsonVonErsatz(
    ersatz.hole(
      "/v2/calls",
      json("POST", {
        command_id: `vorspann-${callId}`,
        connection_id: "verbindung_beschreibung",
        from: MANDANTEN_NUMMER,
        to: ZIEL,
        webhook_url: `${OEFFENTLICHE_ADRESSE}${VORSPANN_PFAD}?callId=${callId}`,
      }),
    ),
    "POST /v2/calls",
  );
  return { callId, callControlId: koerper.data.call_control_id };
}

const aktion = (name, koerper) => async (ersatz) => {
  const { callControlId } = await waehle(ersatz);
  return ersatz.hole(
    `/v2/calls/${encodeURIComponent(callControlId)}/actions/${name}`,
    json("POST", koerper),
  );
};

async function bestelleNummer(ersatz) {
  const suche = await jsonVonErsatz(
    ersatz.hole("/v2/available_phone_numbers?filter[country_code]=DE&filter[limit]=1", {
      headers: ZUGANGS_KOPF,
    }),
    "GET /v2/available_phone_numbers",
  );
  const nummer = suche.data[0].phone_number;
  const antwort = await ersatz.hole(
    "/v2/number_orders",
    json("POST", {
      phone_numbers: [{ phone_number: nummer }],
      connection_id: "verbindung_beschreibung",
      customer_reference: "kunde-beschreibung",
    }),
  );
  return { nummer, antwort };
}

async function kennungDerNummer(ersatz, nummer) {
  const liste = await jsonVonErsatz(
    ersatz.hole(`/v2/phone_numbers?filter[phone_number]=${encodeURIComponent(nummer)}`, {
      headers: ZUGANGS_KOPF,
    }),
    "GET /v2/phone_numbers",
  );
  return liste.data[0].id;
}

async function eingehenderAnruf({ ersatz, hermes }, t) {
  const start = await jsonVonErsatz(
    ersatz.hole(EINGEHEND_PFAD, json("POST", { from: ANRUFER, to: MANDANTEN_NUMMER })),
    `POST ${EINGEHEND_PFAD}`,
  );
  const callSid = start.data.call_sid;
  await warteBis(t, { quellen: [hermes.quelle] }, () =>
    hermes.meldungen().some((meldung) => meldung.pfad === EL_BEIN_PFAD),
  );
  return callSid;
}

const TELNYX_AUFRUFE = Object.freeze({
  "GET /v2/tariffs": (ersatz) => ersatz.hole("/v2/tariffs", { headers: ZUGANGS_KOPF }),
  "GET /telnyx/preisliste.csv": (ersatz) => ersatz.hole("/telnyx/preisliste.csv"),
  "POST /v2/calls": (ersatz) =>
    ersatz.hole(
      "/v2/calls",
      json("POST", {
        command_id: "vorspann-beschreibung-wahl",
        connection_id: "verbindung_beschreibung",
        from: MANDANTEN_NUMMER,
        to: ZIEL,
        webhook_url: `${OEFFENTLICHE_ADRESSE}${VORSPANN_PFAD}?callId=beschreibung-wahl`,
      }),
    ),
  "GET /v2/calls/{call_control_id}": async (ersatz) => {
    const { callControlId } = await waehle(ersatz);
    return ersatz.hole(`/v2/calls/${encodeURIComponent(callControlId)}`, { headers: ZUGANGS_KOPF });
  },
  "POST /v2/calls/{call_control_id}/actions/hangup": aktion("hangup", {
    command_id: "auflegen-beschreibung",
  }),
  "POST /v2/calls/{call_control_id}/actions/playback_start": aktion("playback_start", {
    audio_url: "https://hermes-oeffentlich.example/ansage.mp3",
    command_id: "ansage-beschreibung",
  }),
  "POST /v2/calls/{call_control_id}/actions/bridge": aktion("bridge", {
    call_control_id: "cc_el_beschreibung-1",
    command_id: "bruecke-beschreibung",
  }),
  "GET /v2/available_phone_numbers": (ersatz) =>
    ersatz.hole("/v2/available_phone_numbers?filter[country_code]=DE&filter[limit]=2", {
      headers: ZUGANGS_KOPF,
    }),
  "POST /v2/number_orders": async (ersatz) => (await bestelleNummer(ersatz)).antwort,
  "GET /v2/number_orders": async (ersatz) => {
    await (await bestelleNummer(ersatz)).antwort.arrayBuffer();
    return ersatz.hole("/v2/number_orders?filter[customer_reference]=kunde-beschreibung", {
      headers: ZUGANGS_KOPF,
    });
  },
  "GET /v2/phone_numbers": async (ersatz) => {
    const { nummer, antwort } = await bestelleNummer(ersatz);
    await antwort.arrayBuffer();
    return ersatz.hole(`/v2/phone_numbers?filter[phone_number]=${encodeURIComponent(nummer)}`, {
      headers: ZUGANGS_KOPF,
    });
  },
  "DELETE /v2/phone_numbers/{id}": async (ersatz) => {
    const { nummer, antwort } = await bestelleNummer(ersatz);
    await antwort.arrayBuffer();
    const kennung = await kennungDerNummer(ersatz, nummer);
    return ersatz.hole(`/v2/phone_numbers/${encodeURIComponent(kennung)}`, {
      method: "DELETE",
      headers: ZUGANGS_KOPF,
    });
  },
  "GET /v2/detail_records": (ersatz) =>
    ersatz.hole("/v2/detail_records?filter[record_type]=sip-trunking&page[size]=20", {
      headers: ZUGANGS_KOPF,
    }),
  "GET /v2/invoices": (ersatz) => ersatz.hole("/v2/invoices", { headers: ZUGANGS_KOPF }),
  "POST /v2/messages": (ersatz) =>
    ersatz.hole(
      "/v2/messages",
      json("POST", { from: MANDANTEN_NUMMER, to: ZIEL, text: "Ihr Termin ist bestätigt." }),
    ),
  "GET /v2/texml/Accounts/{account_sid}/Calls/{call_sid}": async (ersatz, lauf) => {
    const callSid = await eingehenderAnruf({ ersatz, hermes: lauf.hermes }, lauf.t);
    return ersatz.hole(`/v2/texml/Accounts/${TEXML_KONTO}/Calls/${callSid}`, {
      headers: ZUGANGS_KOPF,
    });
  },
  "POST /v2/texml/Accounts/{account_sid}/Calls/{call_sid}": async (ersatz, lauf) => {
    const callSid = await eingehenderAnruf({ ersatz, hermes: lauf.hermes }, lauf.t);
    return ersatz.hole(`/v2/texml/Accounts/${TEXML_KONTO}/Calls/${callSid}`, {
      method: "POST",
      headers: { "content-type": FORMULAR, ...ZUGANGS_KOPF },
      body: new URLSearchParams({ Status: "completed" }).toString(),
    });
  },
});

async function legeNummerAn(ersatz) {
  const koerper = await jsonVonErsatz(
    ersatz.hole(
      NUMMERN_PFAD,
      json(
        "POST",
        {
          phone_number: MANDANTEN_NUMMER,
          label: "hermes-nummer-beschreibung",
          provider: "sip_trunk",
          agent_id: AGENT_ID,
        },
        EL_KOPF,
      ),
    ),
    `POST ${NUMMERN_PFAD}`,
  );
  const kennung = koerper.phone_number_id;
  await jsonVonErsatz(
    ersatz.hole(
      `${NUMMERN_PFAD}/${encodeURIComponent(kennung)}`,
      json(
        "PATCH",
        {
          inbound_trunk_config: {
            credentials: { username: SIP_BENUTZER, password: SIP_PASSWORT },
            allowed_numbers: [MANDANTEN_NUMMER],
            allowed_addresses: ["0.0.0.0/0"],
          },
        },
        EL_KOPF,
      ),
    ),
    `PATCH ${NUMMERN_PFAD}/{phone_number_id}`,
  );
  return kennung;
}

const beauftrageAnruf = async (ersatz) =>
  ersatz.hole(
    AUFTRAG_PFAD,
    json(
      "POST",
      {
        agent_id: AGENT_ID,
        agent_phone_number_id: await legeNummerAn(ersatz),
        to_number: ZIEL,
        async: true,
      },
      EL_KOPF,
    ),
  );

async function legeGeheimnisAn(ersatz) {
  const koerper = await jsonVonErsatz(
    ersatz.hole(
      GEHEIMNISSE_PFAD,
      json("POST", { type: "new", name: "hermes-init-token", value: "wert-beschreibung" }, EL_KOPF),
    ),
    `POST ${GEHEIMNISSE_PFAD}`,
  );
  return koerper.secret_id;
}

async function gespraechMitBindung({ ersatz, hermes }, t) {
  const { callId } = await waehle(ersatz);
  await jsonVonErsatz(
    ersatz.hole(
      "/v2/calls",
      json("POST", {
        command_id: `vorspann-${callId}-el`,
        from: MANDANTEN_NUMMER,
        to: `sip:${AGENT_ID}@sip.rtc.elevenlabs.io`,
        custom_headers: [{ name: "X-Hermes-Call-Binding", value: `bindung-${callId}` }],
      }),
    ),
    "POST /v2/calls (EL-Bein)",
  );
  const bindung = await warteBis(t, { quellen: [hermes.quelle] }, () =>
    hermes
      .meldungen()
      .find(
        (meldung) => meldung.pfad === INIT_PFAD && meldung.daten?.conversation_id?.endsWith(callId),
      ),
  );
  return bindung.daten.conversation_id;
}

const gespraechsPfad = (kennung) => `${GESPRAECHE_PFAD}/${encodeURIComponent(kennung)}`;

const ELEVENLABS_AUFRUFE = Object.freeze({
  "POST /v1/text-to-speech/{voice_id}/stream": (ersatz) =>
    ersatz.hole(
      "/v1/text-to-speech/stimme_beschreibung/stream",
      json(
        "POST",
        { text: "Guten Tag, hier spricht eine KI.", model_id: "eleven_flash_v2_5" },
        EL_KOPF,
      ),
    ),
  "GET /v1/convai/conversations": (ersatz) =>
    ersatz.hole(`${GESPRAECHE_PFAD}?page_size=30`, { headers: EL_KOPF }),
  "GET /v1/convai/conversations/{conversation_id}": (ersatz, lauf) =>
    ersatz.hole(gespraechsPfad(lauf.gespraech), { headers: EL_KOPF }),
  "DELETE /v1/convai/conversations/{conversation_id}": async (ersatz, lauf) =>
    ersatz.hole(gespraechsPfad(await gespraechMitBindung(lauf, lauf.t)), {
      method: "DELETE",
      headers: EL_KOPF,
    }),
  "GET /v1/convai/phone-numbers": async (ersatz) => {
    const kennung = await legeNummerAn(ersatz);
    const antwort = await ersatz.hole(NUMMERN_PFAD, { headers: EL_KOPF });
    const liste = await antwort.clone().json();
    assert.ok(
      liste.some((nummer) => nummer.phone_number_id === kennung),
      `GET ${NUMMERN_PFAD} nennt die angelegte Nummer, damit das Schema der Einträge geprüft wird`,
    );
    return antwort;
  },
  "POST /v1/convai/phone-numbers": (ersatz) =>
    ersatz.hole(
      NUMMERN_PFAD,
      json(
        "POST",
        {
          phone_number: "+4930555000392",
          label: "hermes-zweite-nummer",
          provider: "sip_trunk",
          agent_id: AGENT_ID,
        },
        EL_KOPF,
      ),
    ),
  "GET /v1/convai/phone-numbers/{phone_number_id}": async (ersatz) =>
    ersatz.hole(`${NUMMERN_PFAD}/${encodeURIComponent(await legeNummerAn(ersatz))}`, {
      headers: EL_KOPF,
    }),
  "PATCH /v1/convai/phone-numbers/{phone_number_id}": async (ersatz) =>
    ersatz.hole(
      `${NUMMERN_PFAD}/${encodeURIComponent(await legeNummerAn(ersatz))}`,
      json("PATCH", { agent_id: AGENT_ID }, EL_KOPF),
    ),
  "DELETE /v1/convai/phone-numbers/{phone_number_id}": async (ersatz) =>
    ersatz.hole(`${NUMMERN_PFAD}/${encodeURIComponent(await legeNummerAn(ersatz))}`, {
      method: "DELETE",
      headers: EL_KOPF,
    }),
  [`POST ${AUFTRAG_PFAD}`]: beauftrageAnruf,
  "GET /v1/convai/settings": (ersatz) => ersatz.hole("/v1/convai/settings", { headers: EL_KOPF }),
  "GET /v1/convai/secrets": async (ersatz) => {
    await legeGeheimnisAn(ersatz);
    return ersatz.hole(`${GEHEIMNISSE_PFAD}?search=hermes`, { headers: EL_KOPF });
  },
  "POST /v1/convai/secrets": (ersatz) =>
    ersatz.hole(
      GEHEIMNISSE_PFAD,
      json("POST", { type: "new", name: "hermes-zweites", value: "wert-zwei" }, EL_KOPF),
    ),
  "PATCH /v1/convai/secrets/{secret_id}": async (ersatz) =>
    ersatz.hole(
      `${GEHEIMNISSE_PFAD}/${encodeURIComponent(await legeGeheimnisAn(ersatz))}`,
      json("PATCH", { type: "update", name: "hermes-init-token", value: "wert-neu" }, EL_KOPF),
    ),
  "GET /v1/convai/agents/{agent_id}": (ersatz) =>
    ersatz.hole(`/v1/convai/agents/${AGENT_ID}`, { headers: EL_KOPF }),
  "PATCH /v1/convai/agents/{agent_id}": (ersatz) =>
    ersatz.hole(
      `/v1/convai/agents/${AGENT_ID}`,
      json("PATCH", { name: "Hermes Staging", conversation_config: { tts: { speed: 1.2 } } }, EL_KOPF),
    ),
});

async function pruefeAntwortenDesDiensts({ lauf, dienst, aufrufe, fassungen = [ladeFassung(dienst)] }) {
  const eintraege = (await holePfade(lauf.ersatz)).filter(
    (eintrag) => eintrag.dienst === dienst && ohneHilfswege(eintrag),
  );
  assert.ok(eintraege.length > 0, `GET ${PFADE_PFAD} nennt Wege des Diensts ${dienst}`);
  const genannt = new Set(eintraege.map(schluesselVon));
  const befunde = Object.keys(aufrufe)
    .filter((schluessel) => !genannt.has(schluessel))
    .map((schluessel) => `${dienst} ${schluessel}: Weg fehlt in GET ${PFADE_PFAD} des Ersatz`);
  for (const eintrag of eintraege) {
    const aufruf = aufrufe[schluesselVon(eintrag)];
    if (!aufruf) {
      befunde.push(`${dienst} ${schluesselVon(eintrag)}: keine Antwortprüfung`);
      continue;
    }
    befunde.push(
      ...pruefeAntwort({
        fassung: fassungen.find((kandidat) => findeOperation(kandidat, eintrag.methode, eintrag.vorlage)) ?? fassungen[0],
        methode: eintrag.methode,
        vorlage: eintrag.vorlage,
        ...(await antwortVon(await aufruf(lauf.ersatz, lauf))),
      }),
    );
  }
  return befunde;
}

function aufgeloest(fassung, schema) {
  let aktuell = schema;
  while (typeof aktuell?.$ref === "string") {
    const teile = aktuell.$ref.replace(/^#\//, "").split("/");
    aktuell = teile.reduce((stelle, teil) => stelle?.[teil], fassung);
  }
  return aktuell;
}

const GANZZAHL = /^-?\d+$/;
const ZAHL = /^-?\d+(\.\d+)?$/;
const WAHRHEIT = Object.freeze({ true: true, false: false });

function formularAlsWert(formular, schema) {
  return Object.fromEntries(
    Object.entries(formular).map(([name, text]) => {
      const art = schema?.properties?.[name]?.type;
      if (art === "integer" && GANZZAHL.test(text)) return [name, Number(text)];
      if (art === "number" && ZAHL.test(text)) return [name, Number(text)];
      if (art === "boolean" && text in WAHRHEIT) return [name, WAHRHEIT[text]];
      return [name, text];
    }),
  );
}

function fehlendeKoepfe(operation, { kopf, weg }) {
  const parameter = operation.parameters ?? [];
  return parameter
    .filter((eintrag) => eintrag.in === "header" && eintrag.required)
    .filter(({ name }) => !kopf[name.toLowerCase()])
    .map((eintrag) => ({ weg, zeiger: `kopf:${eintrag.name}`, meldung: "Pflicht-Kopf fehlt" }));
}

function inhaltstyp(kopf) {
  const [art] = (kopf["content-type"] ?? "").split(";");
  return art.trim().toLowerCase();
}

function meldungsWert({ fassung, inhalt, art, meldung }) {
  if (art !== FORMULAR) return meldung.daten;
  return formularAlsWert(meldung.formular ?? {}, aufgeloest(fassung, inhalt.schema));
}

function pruefeMeldung({ fassung, webhook, meldung }) {
  const weg = `Meldung ${webhook} an ${meldung.pfad}`;
  const operation = fassung.webhooks?.[webhook]?.post;
  if (!operation) return [{ weg, zeiger: "/", meldung: "Webhook steht nicht in der Beschreibung" }];
  const befunde = fehlendeKoepfe(operation, { kopf: meldung.kopf, weg });
  const inhalte = operation.requestBody?.content ?? {};
  const art = inhaltstyp(meldung.kopf);
  const inhalt = inhalte[art];
  if (!inhalt) {
    const erwartet = Object.keys(inhalte).join(", ");
    const zeile = `Inhaltstyp ${art || "(keiner)"} statt ${erwartet}`;
    return [...befunde, { weg, zeiger: "kopf:content-type", meldung: zeile }];
  }
  const schemaTeile = ["webhooks", webhook, "post", "requestBody", "content", art, "schema"];
  const wert = meldungsWert({ fassung, inhalt, art, meldung });
  return [...befunde, ...pruefeWert({ fassung, schemaTeile, wert, weg })];
}

const artVon = ({ pfad, formular }) =>
  formular?.CallbackSource === "call-cost-events" ? KOSTENFORMULAR : pfad;

function webhookFuer(meldung) {
  if (meldung.pfad === VORSPANN_PFAD) return TELNYX_EREIGNISSE[meldung.ereignis] ?? null;
  return TEXML_MELDUNGEN[artVon(meldung)]?.webhook ?? null;
}

test(
  "ERSATZ-BESCHREIBUNG-TE-1: telnyx antwortet auf jedem Weg aus GET /ersatz/pfade so, wie die Beschreibung von Telnyx es sagt",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const lauf = { ...(await starteMitAttrappe(t)), t };
    const befunde = await pruefeAntwortenDesDiensts({
      lauf,
      dienst: "telnyx",
      aufrufe: TELNYX_AUFRUFE,
      fassungen: [ladeFassung("telnyx"), ladeFassung(TELNYX_PORTAL)],
    });
    assert.deepEqual(
      befunde,
      [],
      `Abweichungen von der Telnyx-Beschreibung:\n${beschreibeBefunde(befunde)}`,
    );
  },
);

test(
  "ERSATZ-BESCHREIBUNG-TE-2: elevenlabs antwortet auf jedem Weg aus GET /ersatz/pfade so, wie die Beschreibung von ElevenLabs es sagt, auch für ein laufendes und ein beendetes Gespräch",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const lauf = { ...(await starteMitAttrappe(t)), t };
    const gespraech = await gespraechMitBindung(lauf, t);
    const fassung = ladeFassung("elevenlabs");
    const vorlage = "/v1/convai/conversations/{conversation_id}";
    const laufend = await antwortVon(
      await lauf.ersatz.hole(gespraechsPfad(gespraech), { headers: EL_KOPF }),
    );
    const befundeLaufend = pruefeAntwort({ fassung, methode: "GET", vorlage, ...laufend });
    await jsonVonErsatz(
      lauf.ersatz.hole(gespraechsPfad(gespraech), { method: "DELETE", headers: EL_KOPF }),
      `DELETE ${vorlage}`,
    );
    const befunde = await pruefeAntwortenDesDiensts({
      lauf: { ...lauf, gespraech },
      dienst: "elevenlabs",
      aufrufe: ELEVENLABS_AUFRUFE,
    });
    assert.deepEqual(
      [
        ...befundeLaufend.map((befund) => ({ ...befund, weg: `${befund.weg} (laufend)` })),
        ...befunde,
      ],
      [],
      `Abweichungen von der ElevenLabs-Beschreibung:\n${beschreibeBefunde([...befundeLaufend, ...befunde])}`,
    );
  },
);

test(
  "ERSATZ-BESCHREIBUNG-TE-3: die Meldungen des Ersatzes an Hermes folgen den Ereignisschemas von Telnyx, und jede Meldung ohne Ereignisschema ist mit Namen genannt",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const lauf = { ...(await starteMitAttrappe(t)), t };
    const { ersatz, hermes } = lauf;
    const gespraech = await gespraechMitBindung(lauf, t);
    await warteAufMeldungen(t, hermes, {
      worauf: "call.playback.ended",
      bedingung: (meldungen) =>
        meldungen.some((meldung) => meldung.ereignis === "call.playback.ended"),
    });
    await jsonVonErsatz(
      ersatz.hole(gespraechsPfad(gespraech), { method: "DELETE", headers: EL_KOPF }),
      "DELETE des Gesprächs",
    );
    const auftrag = await jsonVonErsatz(beauftrageAnruf(ersatz), `POST ${AUFTRAG_PFAD}`);
    await jsonVonErsatz(
      ersatz.hole(gespraechsPfad(auftrag.conversation_id), { method: "DELETE", headers: EL_KOPF }),
      "DELETE des von ElevenLabs gewählten Gesprächs",
    );
    const callSid = await eingehenderAnruf(lauf, t);
    await jsonVonErsatz(
      ersatz.hole(`/v2/texml/Accounts/${TEXML_KONTO}/Calls/${callSid}`, {
        method: "POST",
        headers: { "content-type": FORMULAR, ...ZUGANGS_KOPF },
        body: new URLSearchParams({
          Url: `${OEFFENTLICHE_ADRESSE}${UMLEITUNG_PFAD}?callId=${callSid}`,
          Method: "POST",
        }).toString(),
      }),
      "POST TeXML-Umleitung",
    );
    const alleArten = (meldungen) => {
      const ereignisse = new Set(meldungen.map((meldung) => meldung.ereignis));
      const pfade = new Set(meldungen.map(artVon));
      return (
        Object.keys(TELNYX_EREIGNISSE).every((ereignis) => ereignisse.has(ereignis)) &&
        Object.keys(TEXML_MELDUNGEN).every((pfad) => pfade.has(pfad)) &&
        pfade.has(KOSTENFORMULAR) &&
        pfade.has(UMLEITUNG_PFAD)
      );
    };
    await warteAufMeldungen(t, hermes, {
      worauf: `je eine Meldung ${[...Object.keys(TELNYX_EREIGNISSE), ...Object.keys(TEXML_MELDUNGEN), KOSTENFORMULAR, UMLEITUNG_PFAD].join(", ")}`,
      bedingung: alleArten,
    });
    const fassung = ladeFassung("telnyx");
    const befunde = [];
    const unbenannt = [];
    for (const meldung of hermes.meldungen()) {
      const webhook = webhookFuer(meldung);
      if (webhook) befunde.push(...pruefeMeldung({ fassung, webhook, meldung }));
      else if (!UNGEPRUEFT[artVon(meldung)]) unbenannt.push(`${meldung.methode} ${artVon(meldung)}`);
    }
    for (const [pfad, grund] of Object.entries(UNGEPRUEFT))
      t.diagnostic(`ungeprüft ${pfad}: ${grund}`);
    assert.deepEqual(
      unbenannt,
      [],
      "jede Meldung des Ersatzes an Hermes ist gegen ein Ereignisschema geprüft oder als ungeprüft genannt",
    );
    for (const [pfad, { status }] of Object.entries(TEXML_MELDUNGEN)) {
      const meldung = hermes.meldungen().find((kandidat) => kandidat.pfad === pfad);
      assert.equal(
        meldung.formular?.CallStatus,
        status,
        `die Meldung an ${pfad} hat CallStatus ${status}`,
      );
    }
    assert.deepEqual(
      befunde,
      [],
      `Abweichungen der Meldungen von den Ereignisschemas:\n${beschreibeBefunde(befunde)}`,
    );
  },
);
