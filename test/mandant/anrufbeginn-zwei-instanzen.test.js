import { test } from "node:test";
import assert from "node:assert/strict";

import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import { DEFAULT_TIMEZONE } from "../../src/begriffe/sprache-zeit.ts";
import { DOMESTIC_TEST_NUMBER, EL_INBOUND_ACCESS_BOOT_ENV, postTelnyxIncoming, seedState, seedWithTelnyxNumber, seedLaufenderAnruf } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { initInhaltFuer, vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { elInboundInitSpawnEnv, initBindungsKoerper, spawnSeedWartenderElCall } from "../_iel-inbound-harness.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { starteGelingendesZusammenfassungsModell } from "../helpers/zusammenfassungs-modell.js";
import { transkriptGeschlossen } from "../anrufe/transkript-protokoll.js";

const TENANT = BOOTSTRAP_TENANT_ID;
const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const AGENT_ID = "agent_anrufbeginn";
const KUNDE_LESEN = /FROM tenant t\s/;
const KUNDE_LESEN_LOG = "[pg] kunde lesen fehlgeschlagen";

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

async function mitInstanzB({ env, seed, vorStart = stammdatenVorDemStart(ALT) }, lauf) {
  const srv = await starteHermesAufPglite({ env, seed, vorStart });
  try {
    await srv.leseSpeicher();
    return await lauf(srv);
  } finally {
    await srv.stop();
  }
}

const WARTENDER_ANRUF = "call_anrufbeginn_ein";
const BINDUNG = "7".padStart(32, "0");

async function initAntwort(srv) {
  const antwort = await abrufMitFrist(`${srv.localUrl}${ELEVENLABS_INIT_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", [INIT_TOKEN_HEADER]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
    body: JSON.stringify(initBindungsKoerper({ bindung: BINDUNG, agentId: AGENT_ID, conversationId: "conv_anrufbeginn" })),
  });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `der eingehende Anruf muss angenommen werden: ${text}`);
  const inhalt = JSON.parse(text);
  return { erstesWort: inhalt.conversation_config_override.agent.first_message, variablen: inhalt.dynamic_variables };
}

const eingangUeberElevenLabs = (lauf) =>
  mitInstanzB(
    {
      env: elInboundInitSpawnEnv(AGENT_ID),
      seed: spawnSeedWartenderElCall({ callId: WARTENDER_ANRUF, bindungsToken: BINDUNG, answeredVorS: 1 }),
    },
    lauf,
  );

test("aendert A Namen und Zeitzone des Kunden, begruesst B den naechsten eingehenden Anrufer mit dem neuen Namen und rechnet in der neuen Zeitzone", { timeout: ZEITGRENZE_MS }, async () => {
  await eingangUeberElevenLabs(async (srv) => {
    await stammdatenAufA(srv, NEU);

    const { erstesWort, variablen } = await initAntwort(srv);

    assert.ok(erstesWort.includes(NEU.name), `Begruessung nennt den neuen Namen: ${erstesWort}`);
    assert.ok(!erstesWort.includes(ALT.vorname), `Begruessung nennt nicht mehr den alten Namen aus der Kopie von B: ${erstesWort}`);
    assert.ok(String(variablen.owner_name).includes(NEU.name), `Gespraechsagent kennt den neuen Namen: ${variablen.owner_name}`);
    assert.equal(variablen.owner_timezone, NEU.zone, "Gespraechsagent rechnet in der Zeitzone, die A gesetzt hat");
  });
});

test("ist die Kundenzeile auf B nicht lesbar, nimmt B den eingehenden Anruf trotzdem an, ohne Namen, in der Standard-Zeitzone, und meldet den Lesefehler", { timeout: ZEITGRENZE_MS }, async () => {
  await eingangUeberElevenLabs(async (srv) => {
    await srv.stoeren.mitFehler(KUNDE_LESEN);

    const { erstesWort, variablen } = await initAntwort(srv);

    assert.ok(!erstesWort.includes(ALT.vorname), `ohne lesbaren Kunden nennt die Begruessung keinen geratenen oder alten Namen: ${erstesWort}`);
    assert.ok(!String(variablen.owner_name).includes(ALT.vorname), `Gespraechsagent bekommt keinen alten Namen: ${variablen.owner_name}`);
    assert.equal(variablen.owner_timezone, DEFAULT_TIMEZONE, "ohne lesbaren Kunden gilt die Standard-Zeitzone, nicht die alte Kopie");
    assert.ok(srv.stdout.includes(KUNDE_LESEN_LOG), "der Lesefehler steht im Log");
  });
});

const EIGENTUEMER_BEGRUESSUNG = Object.freeze({
  INBOUND_OWNER_GREETING_ENABLED: "true",
  INBOUND_OWNER_GREETING_TENANT_IDS: TENANT,
});

let anrufNr = 0;
async function eingehenderAnrufVon(t, srv, from) {
  anrufNr += 1;
  const callSid = `CAanrufbeginn${anrufNr}`;
  const antwort = await postTelnyxIncoming(srv, { from, callSid });
  assert.equal(antwort.status, HTTP_OK, `/voice/incoming von ${from}`);
  return srv.warteBis(t, async () => (await srv.leseSpeicher()).calls.find((call) => call.twilioSid === callSid));
}

const eingangUeberTelnyx = (lauf) => mitInstanzB({ env: EIGENTUEMER_BEGRUESSUNG, seed: seedWithTelnyxNumber() }, lauf);

test("aendert A die eigene Nummer des Kunden, erkennt B beim naechsten eingehenden Anruf die neue Nummer als Kunden und die alte nicht mehr", { timeout: ZEITGRENZE_MS }, async (t) => {
  await eingangUeberTelnyx(async (srv) => {
    await stammdatenAufA(srv, { ...ALT, nummer: NEU.nummer });

    const vonAlt = await eingehenderAnrufVon(t, srv, ALT.nummer);
    const vonNeu = await eingehenderAnrufVon(t, srv, NEU.nummer);

    assert.equal(vonAlt.callerIsOwner, false, "von der alten Nummer ruft nicht mehr der Kunde an");
    assert.equal(vonNeu.callerIsOwner, true, "von der neuen Nummer ruft der Kunde an");
  });
});

test("ist die Kundenzeile auf B nicht lesbar, behandelt B auch einen Anruf von der eigenen Nummer wie einen fremden", { timeout: ZEITGRENZE_MS }, async (t) => {
  await eingangUeberTelnyx(async (srv) => {
    await srv.stoeren.mitFehler(KUNDE_LESEN);

    const anruf = await eingehenderAnrufVon(t, srv, ALT.nummer);

    assert.equal(anruf.callerIsOwner, false, "ohne frisch gelesene eigene Nummer keine Eigentuemer-Begruessung");
  });
});

test("aendert A Namen und Zeitzone des Kunden, nennt der Gespraechsagent eines Anrufs ueber B den neuen Namen und rechnet in der neuen Zeitzone", { timeout: ZEITGRENZE_MS }, async () => {
  await mitInstanzB(
    {
      env: { ALLOWED_COUNTRY_CODES: "+49", ELEVENLABS_OUTBOUND_ENABLED: "true", ...vorspannMandantenUmgebung([TENANT]) },
      seed: seedState({ tenants: [{ id: TENANT, status: "active", ownerName: ALT.name, firstName: ALT.vorname }] }),
    },
    async (srv) => {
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
    },
  );
});

const ANGENOMMEN = "2026-01-01T00:00:00.000Z";
const ANRUFER_ZEILEN = [
  { role: "caller", text: "Guten Tag, ich moechte gerne einen Termin vereinbaren.", at: ANGENOMMEN },
  { role: "caller", text: "Am Donnerstag um zehn Uhr waere mir recht.", at: ANGENOMMEN },
];
const ERSTER = "posteingang_erster";
const ZWEITER = "posteingang_zweiter";

const eingangMitInhalt = (id) =>
  mitGespraech(seedLaufenderAnruf({
    id,
    direction: "inbound",
    from: "+4915112345678",
    to: DOMESTIC_TEST_NUMBER.e164,
    transcript: ANRUFER_ZEILEN,
  }));

async function anrufEndet(srv, callId) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId}`, {
    method: "POST",
    body: new URLSearchParams({ CallStatus: "completed" }),
  });
  assert.equal(antwort.status, HTTP_OK);
}

const anrufImSpeicher = async (srv, callId) => (await srv.leseSpeicher()).calls.find((call) => call.id === callId);

async function ersterAbgeschlossen(t, srv) {
  await anrufEndet(srv, ERSTER);
  await srv.warteBis(t, () => transkriptGeschlossen(srv.sql, ERSTER));
}

async function zweiterImPosteingang(t, srv) {
  await anrufEndet(srv, ZWEITER);
  await srv.warteBis(t, async () => (await anrufImSpeicher(srv, ZWEITER))?.inboxEntryAt);
}

async function nachDemGespraech(lauf) {
  const modell = await starteGelingendesZusammenfassungsModell("Termin am Donnerstag.");
  const calls = [eingangMitInhalt(ERSTER), eingangMitInhalt(ZWEITER)];
  const gespraeche = await starteFertigeGespraeche(calls);
  try {
    return await mitInstanzB({ env: { ...gespraeche.env, ANTHROPIC_BASE_URL: modell.url }, seed: seedState({ calls }) }, lauf);
  } finally {
    await modell.close();
    await gespraeche.close();
  }
}

test("schaltet A die Zusammenfassungen ab, legt B fuer einen danach beendeten eingehenden Anruf keinen Posteingangs-Eintrag an", { timeout: ZEITGRENZE_MS }, async (t) => {
  await nachDemGespraech(async (srv) => {
    await zusammenfassungenAufA(srv, false);
    await ersterAbgeschlossen(t, srv);

    await zusammenfassungenAufA(srv, true);
    await zweiterImPosteingang(t, srv);

    assert.ok((await anrufImSpeicher(srv, ZWEITER)).inboxEntryAt, "Gegenprobe: mit dem Recht entsteht der Eintrag");
    assert.equal((await anrufImSpeicher(srv, ERSTER)).inboxEntryAt ?? null, null, "B hat das abgeschaltete Recht aus seiner alten Kopie angewandt");
  });
});

test("ist die Kundenzeile auf B nicht lesbar, legt B fuer einen beendeten eingehenden Anruf keinen Posteingangs-Eintrag an", { timeout: ZEITGRENZE_MS }, async (t) => {
  await nachDemGespraech(async (srv) => {
    await srv.stoeren.mitFehler(KUNDE_LESEN);
    await ersterAbgeschlossen(t, srv);

    await srv.stoeren.aufheben();
    await zweiterImPosteingang(t, srv);

    assert.ok((await anrufImSpeicher(srv, ZWEITER)).inboxEntryAt, "Gegenprobe: lesbar und mit dem Recht entsteht der Eintrag");
    assert.equal((await anrufImSpeicher(srv, ERSTER)).inboxEntryAt ?? null, null, "ohne lesbaren Kunden gilt das Recht auf Zusammenfassung als aus");
  });
});
