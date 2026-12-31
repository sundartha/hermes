import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";

import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import { DEFAULT_TIMEZONE } from "../../src/begriffe/sprache-zeit.ts";
import { DOMESTIC_TEST_NUMBER, EL_INBOUND_ACCESS_BOOT_ENV, postTelnyxIncoming, seedState, seedWithTelnyxNumber, seedLaufenderAnruf } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { initInhaltFuer, vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { elInboundInitSpawnEnv, initBindungsKoerper, spawnSeedWartenderElCall } from "../_iel-inbound-harness.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { starteGelingendesZusammenfassungsModell } from "../helpers/zusammenfassungs-modell.js";
import { alleLeitungenFrei } from "../anrufe/elevenlabs-waehlt-hermes.js";
import { transkriptGeschlossen } from "../anrufe/transkript-protokoll.js";

const TENANT = BOOTSTRAP_TENANT_ID;
const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const AGENT_ID = "agent_anrufbeginn";
const KUNDE_NICHT_LESBAR = Object.freeze({ tabelle: "settings", bei: "lesen", wenn: `gelesen.tenant_id = '${TENANT}'` });

const ALT = Object.freeze({ name: "Jonas Beispiel", vorname: "Jonas", zone: "America/New_York", nummer: "+4915100000001" });
const NEU = Object.freeze({ name: "Petra Neumann", vorname: "Petra", zone: "Asia/Tokyo", nummer: "+4915100000002" });

const stammdatenVorDemStart = (werte) => [
  {
    text: "UPDATE tenant SET owner_name = $2, first_name = $3, timezone = $4, private_number = $5 WHERE id = $1",
    werte: [TENANT, werte.name, werte.vorname, werte.zone, werte.nummer],
  },
];

const stammdatenAufA = (srv, werte) =>
  srv.sql("UPDATE tenant SET owner_name = $2, first_name = $3, timezone = $4, private_number = $5 WHERE id = $1", [
    TENANT,
    werte.name,
    werte.vorname,
    werte.zone,
    werte.nummer,
  ]);

const zusammenfassungenAufA = (srv, erlaubt) =>
  srv.sql("UPDATE settings SET allow_summaries = $2 WHERE tenant_id = $1", [TENANT, erlaubt]);

async function instanzB({ env, seed }) {
  const srv = await starteHermesAufTestdatenbank({ env, seed, vorStart: stammdatenVorDemStart(ALT) });
  await srv.leseSpeicher();
  return srv;
}

describe("Eingehender Anruf ueber ElevenLabs", () => {
  const NACH_AENDERUNG = { callId: "call_anrufbeginn_geaendert", bindungsToken: "7".padStart(32, "0"), answeredVorS: 1 };
  const NICHT_LESBAR = { callId: "call_anrufbeginn_nicht_lesbar", bindungsToken: "8".padStart(32, "0"), answeredVorS: 1 };
  let srv;

  before(async () => {
    const seed = spawnSeedWartenderElCall(NACH_AENDERUNG);
    const [weiterer] = spawnSeedWartenderElCall(NICHT_LESBAR).calls;
    seed.calls.push({ ...weiterer, twilioSid: `CA${NICHT_LESBAR.callId}` });
    srv = await instanzB({ env: elInboundInitSpawnEnv(AGENT_ID), seed });
  });
  after(() => srv?.stop());

  async function initAntwort({ callId, bindungsToken }) {
    const antwort = await abrufMitFrist(`${srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
      body: JSON.stringify(initBindungsKoerper({ bindung: bindungsToken, agentId: AGENT_ID, conversationId: `conv_${callId}` })),
    });
    const text = await antwort.text();
    assert.equal(antwort.status, HTTP_OK, `der eingehende Anruf muss angenommen werden: ${text}`);
    const inhalt = JSON.parse(text);
    return { erstesWort: inhalt.conversation_config_override.agent.first_message, variablen: inhalt.dynamic_variables };
  }

  test("aendert A Namen und Zeitzone des Kunden, begruesst B den naechsten eingehenden Anrufer mit dem neuen Namen und rechnet in der neuen Zeitzone", { timeout: ZEITGRENZE_MS }, async () => {
    await stammdatenAufA(srv, NEU);

    const { erstesWort, variablen } = await initAntwort(NACH_AENDERUNG);

    assert.ok(erstesWort.includes(NEU.name), `Begruessung nennt den neuen Namen: ${erstesWort}`);
    assert.ok(!erstesWort.includes(ALT.vorname), `Begruessung nennt nicht mehr den alten Namen aus der Kopie von B: ${erstesWort}`);
    assert.ok(String(variablen.owner_name).includes(NEU.name), `Gespraechsagent kennt den neuen Namen: ${variablen.owner_name}`);
    assert.equal(variablen.owner_timezone, NEU.zone, "Gespraechsagent rechnet in der Zeitzone, die A gesetzt hat");
  });

  test("ist die Kundenzeile auf B nicht lesbar, nimmt B den eingehenden Anruf trotzdem an, ohne Namen und in der Standard-Zeitzone", { timeout: ZEITGRENZE_MS }, async (t) => {
    await stammdatenAufA(srv, ALT);
    const stoerung = await stoereDatenbank(t, srv.sql, KUNDE_NICHT_LESBAR);

    const { erstesWort, variablen } = await initAntwort(NICHT_LESBAR);
    await stoerung.beheben();

    assert.ok(!erstesWort.includes(ALT.vorname), `ohne lesbaren Kunden nennt die Begruessung keinen geratenen oder alten Namen: ${erstesWort}`);
    assert.ok(!String(variablen.owner_name).includes(ALT.vorname), `Gespraechsagent bekommt keinen alten Namen: ${variablen.owner_name}`);
    assert.equal(variablen.owner_timezone, DEFAULT_TIMEZONE, "ohne lesbaren Kunden gilt die Standard-Zeitzone, nicht die alte Kopie");
  });
});

describe("Eingehender Anruf ueber Telnyx", () => {
  let srv;

  before(async () => {
    srv = await instanzB({ seed: seedWithTelnyxNumber() });
  });
  beforeEach(() => alleLeitungenFrei(srv));
  after(() => srv?.stop());

  async function rufAnVon(from, callSid) {
    const antwort = await postTelnyxIncoming(srv, { from, callSid });
    assert.equal(antwort.status, HTTP_OK, `/voice/incoming von ${from}`);
  }

  const angenommen = (t, callSid) => srv.warteBis(t, async () => (await srv.leseSpeicher()).calls.find((call) => call.twilioSid === callSid));

  test("aendert A die eigene Nummer des Kunden, erkennt B beim naechsten eingehenden Anruf die neue Nummer als Kunden und die alte nicht mehr", { timeout: ZEITGRENZE_MS }, async (t) => {
    await stammdatenAufA(srv, { ...ALT, nummer: NEU.nummer });

    await rufAnVon(ALT.nummer, "CAanrufbeginnAlt");
    await rufAnVon(NEU.nummer, "CAanrufbeginnNeu");

    assert.equal((await angenommen(t, "CAanrufbeginnAlt")).callerIsOwner, false, "von der alten Nummer ruft nicht mehr der Kunde an");
    assert.equal((await angenommen(t, "CAanrufbeginnNeu")).callerIsOwner, true, "von der neuen Nummer ruft der Kunde an");
  });

  test("ist die Kundenzeile auf B nicht lesbar, behandelt B auch einen Anruf von der eigenen Nummer wie einen fremden", { timeout: ZEITGRENZE_MS }, async (t) => {
    await stammdatenAufA(srv, ALT);
    const stoerung = await stoereDatenbank(t, srv.sql, KUNDE_NICHT_LESBAR);

    await rufAnVon(ALT.nummer, "CAanrufbeginnNichtLesbar");
    await stoerung.beheben();

    assert.equal((await angenommen(t, "CAanrufbeginnNichtLesbar")).callerIsOwner, false, "ohne frisch gelesene eigene Nummer keine Eigentuemer-Begruessung");
  });
});

test("aendert A Namen und Zeitzone des Kunden, nennt der Gespraechsagent eines Anrufs ueber B den neuen Namen und rechnet in der neuen Zeitzone", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await instanzB({
    env: { ALLOWED_COUNTRY_CODES: "+49", ELEVENLABS_OUTBOUND_ENABLED: "true", ...vorspannMandantenUmgebung([TENANT]) },
    seed: seedState({ tenants: [{ id: TENANT, status: "active", ownerName: ALT.name, firstName: ALT.vorname }] }),
  });
  t.after(() => srv.stop());
  await stammdatenAufA(srv, NEU);

  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: "+4915112340095", objective: "Termin vereinbaren", opening_sentence: "Es geht um einen Termin." }),
  });
  const body = await antwort.json();
  assert.equal(antwort.status, HTTP_OK, JSON.stringify(body));
  const { dynamic_variables: variablen } = await initInhaltFuer(srv, { callId: body.callId });

  assert.ok(String(variablen.owner_name).includes(NEU.name), `Agent nennt den neuen Namen: ${variablen.owner_name}`);
  assert.ok(!String(variablen.owner_name).includes(ALT.vorname), `Agent nennt nicht den alten Namen aus der Kopie von B: ${variablen.owner_name}`);
  assert.equal(variablen.owner_timezone, NEU.zone, "Agent rechnet in der Zeitzone, die A gesetzt hat");
});

const ANGENOMMEN = "2026-01-01T00:00:00.000Z";
const ANRUFER_ZEILEN = [
  { role: "caller", text: "Guten Tag, ich moechte gerne einen Termin vereinbaren.", at: ANGENOMMEN },
  { role: "caller", text: "Am Donnerstag um zehn Uhr waere mir recht.", at: ANGENOMMEN },
];

const eingangMitInhalt = (id) =>
  mitGespraech(seedLaufenderAnruf({
    id,
    direction: "inbound",
    from: "+4915112345678",
    to: DOMESTIC_TEST_NUMBER.e164,
    transcript: ANRUFER_ZEILEN,
  }));

describe("Ende eines eingehenden Anrufs", () => {
  const ABGESCHALTET = "posteingang_abgeschaltet";
  const WIEDER_EINGESCHALTET = "posteingang_wieder_eingeschaltet";
  const NICHT_LESBAR = "posteingang_nicht_lesbar";
  const WIEDER_LESBAR = "posteingang_wieder_lesbar";
  let srv, modell, gespraeche;

  before(async () => {
    modell = await starteGelingendesZusammenfassungsModell("Termin am Donnerstag.");
    const calls = [ABGESCHALTET, WIEDER_EINGESCHALTET, NICHT_LESBAR, WIEDER_LESBAR].map(eingangMitInhalt);
    gespraeche = await starteFertigeGespraeche(calls);
    srv = await instanzB({ env: { ...gespraeche.env, ANTHROPIC_BASE_URL: modell.url }, seed: seedState({ calls }) });
  });
  after(async () => {
    await srv?.stop();
    await modell?.close();
    await gespraeche?.close();
  });

  async function anrufEndet(callId) {
    const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId}`, {
      method: "POST",
      body: new URLSearchParams({ CallStatus: "completed" }),
    });
    assert.equal(antwort.status, HTTP_OK);
  }

  async function posteingang(callId) {
    const { calls } = await srv.leseSpeicher();
    return calls.find((call) => call.id === callId)?.inboxEntryAt ?? null;
  }

  async function endetOhneEintrag(t, callId) {
    await anrufEndet(callId);
    await srv.warteBis(t, () => transkriptGeschlossen(srv.sql, callId));
  }

  async function endetMitEintrag(t, callId) {
    await anrufEndet(callId);
    await srv.warteBis(t, () => posteingang(callId));
  }

  test("schaltet A die Zusammenfassungen ab, legt B fuer einen danach beendeten eingehenden Anruf keinen Posteingangs-Eintrag an", { timeout: ZEITGRENZE_MS }, async (t) => {
    await zusammenfassungenAufA(srv, false);
    await endetOhneEintrag(t, ABGESCHALTET);

    await zusammenfassungenAufA(srv, true);
    await endetMitEintrag(t, WIEDER_EINGESCHALTET);

    assert.equal(await posteingang(ABGESCHALTET), null, "B hat das abgeschaltete Recht aus seiner alten Kopie angewandt");
  });

  test("ist die Kundenzeile auf B nicht lesbar, legt B fuer einen beendeten eingehenden Anruf keinen Posteingangs-Eintrag an", { timeout: ZEITGRENZE_MS }, async (t) => {
    await zusammenfassungenAufA(srv, true);
    const stoerung = await stoereDatenbank(t, srv.sql, KUNDE_NICHT_LESBAR);
    await endetOhneEintrag(t, NICHT_LESBAR);

    await stoerung.beheben();
    await endetMitEintrag(t, WIEDER_LESBAR);

    assert.equal(await posteingang(NICHT_LESBAR), null, "ohne lesbaren Kunden gilt das Recht auf Zusammenfassung als aus");
  });
});
