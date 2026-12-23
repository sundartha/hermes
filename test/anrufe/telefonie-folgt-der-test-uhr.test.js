import assert from "node:assert/strict";
import { test } from "node:test";

import { DOMESTIC_TEST_NUMBER, makeTelnyxSigner, nowSeconds, seedCall, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, makePgTestStore, starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteAblehnendeAttrappe } from "../gemeinsam/vorspann-fahrzeug.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { TELNYX_MESSZEILE_SCHLUESSEL, ELEVENLABS_FEHLERSTATUS_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { beendeAnruf, ergebnisSchreiben, erzeugeTexte } from "../../src/anrufe/eingang.ts";
import { config } from "../../src/config.ts";
import { numberProvisioning } from "../../src/telephony/registry.ts";
import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";

const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const HTTP_BAD_REQUEST = 400;
const HTTP_GATE_PASSIERT = 502;
const HTTP_TOO_MANY = 429;
const MS_PRO_SEKUNDE = 1000;
const MS_PRO_MINUTE = 60 * MS_PRO_SEKUNDE;
const FRIST = { timeout: 120_000 };

const NACH_600_S = 600 * MS_PRO_SEKUNDE;
const NACH_240_S = 240 * MS_PRO_SEKUNDE;

const ZIEL = "+491729999001";
const ZIEL_DECKEL = 1;
const ZIEL_FENSTER_MS = 2 * 60 * MS_PRO_MINUTE;
const KNAPP_VOR_FENSTERENDE_MS = ZIEL_FENSTER_MS - MS_PRO_MINUTE;
const UEBER_DAS_FENSTERENDE_MS = 2 * MS_PRO_MINUTE;

const signer = makeTelnyxSigner();
const BEENDETER_ANRUF = "call_signatur_test_uhr";

const mitBeendetemAnruf = () =>
  seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas" }],
    calls: [
      seedCall({
        id: BEENDETER_ANRUF,
        from: DOMESTIC_TEST_NUMBER.e164,
        to: "+4915112345678",
        status: "completed",
        answeredAt: "2026-01-01T00:00:00.000Z",
        endedAt: "2026-01-01T00:05:00.000Z",
      }),
    ],
  });

async function mitSigniertemServer(pruefe) {
  const srv = await starteHermesAufPglite({
    seed: mitBeendetemAnruf(),
    env: { SKIP_TWILIO_SIGNATURE_CHECK: "false", TELNYX_PUBLIC_KEY: signer.publicKeyBase64 },
  });
  try {
    await pruefe(srv);
  } finally {
    await srv.stop();
  }
}

function frischSigniertMelden(srv) {
  const body = new URLSearchParams({ CallStatus: "completed" }).toString();
  const zeit = String(nowSeconds());
  return abrufMitFrist(`${srv.localUrl}/voice/status?callId=${BEENDETER_ANRUF}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "telnyx-timestamp": zeit,
      "telnyx-signature-ed25519": signer.sign(zeit, body),
    },
    body,
  });
}

test("telefonie-folgt-der-test-uhr: angehalten und um 600 s vorgestellt, weist Hermes einen frisch signierten Telnyx-Webhook ab", FRIST, async () => {
  await mitSigniertemServer(async (srv) => {
    await uhrAnhalten(srv);
    await uhrVorstellen(srv, NACH_600_S);
    const antwort = await frischSigniertMelden(srv);
    assert.equal(
      antwort.status,
      HTTP_FORBIDDEN,
      "die Signaturpruefung liest die Zeit aus der Zeitquelle: 600 s nach dem Zeitstempel des Webhooks liegt er ausserhalb " +
        "des Replay-Fensters von 300 s (REPLAY_WINDOW_S in src/telephony/adapters/telnyx/signature.ts) und wird abgewiesen",
    );
  });
});

test("telefonie-folgt-der-test-uhr: angehalten und um 240 s vorgestellt, nimmt Hermes einen frisch signierten Telnyx-Webhook an", FRIST, async () => {
  await mitSigniertemServer(async (srv) => {
    await uhrAnhalten(srv);
    await uhrVorstellen(srv, NACH_240_S);
    const antwort = await frischSigniertMelden(srv);
    assert.equal(
      antwort.status,
      HTTP_OK,
      "240 s nach dem Zeitstempel liegt der Webhook innerhalb des Replay-Fensters von 300 s und wird angenommen",
    );
  });
});

const mitMandant = () => seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", firstName: "Jonas", ownerName: "Jonas Beispiel" }] });

async function mitAnrufServer(pruefe) {
  const abgelehnt = await starteAblehnendeAttrappe(HTTP_BAD_REQUEST, "zielsperre", [BOOTSTRAP_TENANT_ID]);
  const srv = await starteHermesAufPglite({
    seed: mitMandant(),
    env: {
      ...abgelehnt.env,
      ALLOWED_COUNTRY_CODES: "+49",
      PER_TARGET_CALL_CAP: String(ZIEL_DECKEL),
      PER_TARGET_WINDOW_MS: String(ZIEL_FENSTER_MS),
    },
  });
  try {
    await pruefe(srv);
  } finally {
    await srv.stop();
    await abgelehnt.close();
  }
}

let auftrag = 0;
const rufeZielAn = (srv) =>
  abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: ZIEL, objective: `Auftrag ${++auftrag}`, opening_sentence: `Es geht um Folgendes: Auftrag ${auftrag}.` }),
  });

async function zielGesperrt(srv, meldung) {
  const antwort = await rufeZielAn(srv);
  assert.equal(antwort.status, HTTP_TOO_MANY, meldung);
  assert.equal((await antwort.json()).reason, "ziel_limit");
}

test("telefonie-folgt-der-test-uhr: die Ziel-Sperre greift innerhalb des Zeitfensters der Test-Uhr und endet erst, wenn die Test-Uhr das Fenster verlassen hat", FRIST, async () => {
  await mitAnrufServer(async (srv) => {
    await uhrAnhalten(srv);
    assert.equal((await rufeZielAn(srv)).status, HTTP_GATE_PASSIERT);
    await zielGesperrt(srv, "ein Ziel, das im Zeitfenster schon angerufen wurde, ist gesperrt");
    await uhrVorstellen(srv, KNAPP_VOR_FENSTERENDE_MS);
    await zielGesperrt(srv, "eine Minute vor dem Ende des Zeitfensters der Test-Uhr greift die Ziel-Sperre noch");
    await uhrVorstellen(srv, UEBER_DAS_FENSTERENDE_MS);
    assert.equal(
      (await rufeZielAn(srv)).status,
      HTTP_GATE_PASSIERT,
      "die Ziel-Sperre liest die Zeit aus der Zeitquelle: eine Minute nach dem Ende des Zeitfensters der Test-Uhr " +
        "zaehlt der fruehere Anruf nicht mehr, und der Anruf kommt durch die Gates",
    );
  });
});

function beobachteWecker(t, abstandMs, { lesefristMs } = {}) {
  const gestellt = [];
  const wartende = [];
  let gelesen = 0;
  t.mock.method(globalThis, "setTimeout", (rueckruf, ms, ...argumente) => {
    if (lesefristMs !== undefined && ms === lesefristMs) return { ms };
    const wecker = { ms, ausloesen: () => rueckruf(...argumente) };
    assert.equal(ms, abstandMs, "auf diesem Weg stellt Hermes nur den Wecker des Abfrageabstands");
    gestellt.push(wecker);
    if (wartende.length > 0) {
      gelesen += 1;
      wartende.shift()(wecker);
    }
    return wecker;
  });
  return {
    naechster: () => (gelesen < gestellt.length ? Promise.resolve(gestellt[gelesen++]) : new Promise((weiter) => wartende.push(weiter))),
  };
}

function beobachteAbrufe(t, antwortFuer) {
  const abrufe = [];
  const wartende = [];
  t.mock.method(globalThis, "fetch", async (adresse, init = {}) => {
    const abruf = { adresse: String(adresse), methode: init.method ?? "GET" };
    abrufe.push(abruf);
    for (const warten of wartende.filter(({ art, anzahl }) => abrufe.filter(art).length >= anzahl)) {
      wartende.splice(wartende.indexOf(warten), 1);
      warten.weiter();
    }
    const { status = HTTP_OK, json = {} } = antwortFuer(abruf, abrufe);
    return { ok: status === HTTP_OK, status, json: async () => json, text: async () => JSON.stringify(json) };
  });
  return {
    anzahl: (art) => abrufe.filter(art).length,
    erreicht: (art, anzahl) =>
      abrufe.filter(art).length >= anzahl ? Promise.resolve() : new Promise((weiter) => wartende.push({ art, anzahl, weiter })),
  };
}

const ABFRAGEABSTAND_NUMMER_MS = 1000;
const NUMMER = "+12025550101";
const NUMMER_ID = "num_test_uhr";
const NACHSCHLAGEN = ({ adresse, methode }) => methode === "GET" && adresse.includes("/v2/phone_numbers?");
const IN_PROZESS = { timeout: 30_000 };

function mitLesefrist(t) {
  const vorher = { ...config.store };
  Object.assign(config.store, { webhookZustellungZugriffFristMs: LESEFRIST_MS });
  t.after(() => Object.assign(config.store, vorher));
}

function mitTelnyxKonfig(t) {
  const vorher = { ...config.telephony };
  Object.assign(config.telephony, { telnyxApiKey: TELNYX_MESSZEILE_SCHLUESSEL, telnyxApiBase: "https://telnyx.test" });
  t.after(() => Object.assign(config.telephony, vorher));
}

test("telefonie-folgt-der-test-uhr: eine Nummer, die bei Telnyx noch nicht auffindbar ist, fragt Hermes erst nach dem Abfrageabstand wieder ab, nicht sofort und nicht nie", IN_PROZESS, async (t) => {
  mitTelnyxKonfig(t);
  const wecker = beobachteWecker(t, ABFRAGEABSTAND_NUMMER_MS);
  const telnyx = beobachteAbrufe(t, ({ methode }, abrufe) => {
    if (methode === "POST") return { json: { data: { phone_numbers: [{ phone_number: NUMMER }] } } };
    return { json: { data: abrufe.filter(NACHSCHLAGEN).length < 2 ? [] : [{ id: NUMMER_ID, phone_number: NUMMER }] } };
  });

  const kauf = numberProvisioning()
    .orderNumber({ e164: NUMMER, customerReference: "hermes-num_test_uhr" })
    .catch((fehler) => ({ fehler: fehler.message }));
  const ersterWecker = await Promise.race([
    wecker.naechster(),
    telnyx.erreicht(NACHSCHLAGEN, 2).then(() => null),
    kauf.then(() => null),
  ]);

  assert.ok(
    ersterWecker,
    "nach einer erfolglosen Suche stellt Hermes einen Wecker ueber den Abfrageabstand von 1000 ms " +
      "(RESOURCE_POLL_INTERVAL_MS in src/telephony/adapters/telnyx/numbers.js), statt sofort erneut zu fragen",
  );
  assert.equal(telnyx.anzahl(NACHSCHLAGEN), 1, "bevor der Wecker ausloest, fragt Hermes Telnyx nicht ein zweites Mal");
  ersterWecker.ausloesen();
  assert.deepEqual(await kauf, { e164: NUMMER, providerNumberId: NUMMER_ID }, "nach dem Wecker fragt Hermes erneut und findet die Nummer");
  assert.equal(telnyx.anzahl(NACHSCHLAGEN), 2);
});

const ABFRAGEABSTAND_ERGEBNIS_MS = 2500;
const LESEFRIST_MS = 45_000;
const VERSUCHE_BIS_AUFGABE = 3;
const KONVERSATION = "conv_test_uhr_eingehend";
const ERGEBNISABRUF = ({ adresse }) => adresse.includes(KONVERSATION);

async function eingehenderElAnruf() {
  const { store } = await makePgTestStore();
  const call = store.createCall({ direction: "inbound", from: "+4915112349977", to: "+4930555000377", goal: "Test", tenantId: BOOTSTRAP_TENANT_ID });
  await store.persistCall(call.id);
  await store.recordElevenlabsConversationId(call.id, KONVERSATION);
  const el = elevenlabsOutbound().makeElevenLabsOutbound({
    texte: erzeugeTexte(),
    store,
    config: withConfigNamespaces({
      elevenLabsOutbound: { apiKey: ELEVENLABS_FEHLERSTATUS_SCHLUESSEL, apiBase: "https://el.test", resultPollMs: ABFRAGEABSTAND_ERGEBNIS_MS },
    }),
    beendeAnruf,
    ergebnisSchreiben,
    terminateAndBillCall: async () => {},
    billThunk: () => async () => {},
    finishCall: async () => {},
    endCarrierCall: () => {},
  });
  return { el, callId: call.id };
}

test("telefonie-folgt-der-test-uhr: ist das Ergebnis eines eingehenden ElevenLabs-Anrufs nie fertig, wartet Hermes zwischen den Versuchen den Abfrageabstand und gibt nach dem letzten Versuch ohne weiteres Warten auf", IN_PROZESS, async (t) => {
  mitLesefrist(t);
  const { el, callId } = await eingehenderElAnruf();
  const wecker = beobachteWecker(t, ABFRAGEABSTAND_ERGEBNIS_MS, { lesefristMs: LESEFRIST_MS });
  const anbieter = beobachteAbrufe(t, () => ({ json: { conversation_id: KONVERSATION, status: "in-progress", transcript: [], metadata: {} } }));
  t.mock.method(console, "warn", () => {});

  const nachlauf = el.awaitAndPersistInboundElResult(callId).then(() => "aufgegeben");
  for (let versuch = 1; versuch < VERSUCHE_BIS_AUFGABE; versuch += 1) {
    const naechsterWecker = await Promise.race([wecker.naechster(), anbieter.erreicht(ERGEBNISABRUF, versuch + 1).then(() => null), nachlauf.then(() => null)]);
    assert.ok(naechsterWecker, `nach dem erfolglosen Versuch ${versuch} wartet Hermes den Abfrageabstand (resultPollMs), statt sofort erneut zu fragen oder aufzugeben`);
    assert.equal(anbieter.anzahl(ERGEBNISABRUF), versuch, `vor dem Wecker nach Versuch ${versuch} fragt Hermes ElevenLabs nicht erneut`);
    naechsterWecker.ausloesen();
  }
  const ausgang = await Promise.race([nachlauf, anbieter.erreicht(ERGEBNISABRUF, VERSUCHE_BIS_AUFGABE).then(() => wecker.naechster()).then(() => "wartet")]);

  assert.equal(
    ausgang,
    "aufgegeben",
    `nach dem letzten von ${VERSUCHE_BIS_AUFGABE} Versuchen (EL_TERMINATION_RESULT_ATTEMPTS in src/elevenlabs/outbound.js) ` +
      "gibt Hermes auf, ohne noch einmal den Abfrageabstand zu warten",
  );
  assert.equal(anbieter.anzahl(ERGEBNISABRUF), VERSUCHE_BIS_AUFGABE);
});
