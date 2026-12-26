import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { EL_INBOUND_ACCESS_BOOT_ENV, OWNER_TEST_FIRST_NAME, OWNER_TEST_LAST_NAME } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { beinLegtAuf, vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { BASIS_ENV, aufbau, rufe } from "../helpers/ausgehende-sperren.js";
import { elInboundInitSpawnEnv, initBindungsKoerper, spawnSeedWartenderElCall } from "../_iel-inbound-harness.js";
import { elVon } from "./el-bein-attrappe.js";
import { initInhaltAufPglite } from "./init-inhalt-pglite.js";

const HTTP_OK = 200;
const ZEITGRENZE = { timeout: 120_000 };
const HOECHSTDAUER_S = 7200;
const OWNER = `${OWNER_TEST_FIRST_NAME} ${OWNER_TEST_LAST_NAME}`;
const PLATZHALTER = "{{owner_name}}";
const INIT_PFAD = "/webhooks/elevenlabs/init";
const INIT_TOKEN_KOPF = "x-hermes-init-token";
const AGENT_ID = "agent_3735_besitzer";
const BINDUNG_LAENGE = 32;
const EL_BEIN_SQL = "SELECT 1 FROM call WHERE id = $1 AND (el_call_control_id IS NOT NULL OR status <> 'active')";
const LEITUNGSPLATZ_SQL = "SELECT 1 FROM leitungsplatz WHERE call_id = $1";

const SPRACHFAELLE = [
  {
    sprache: "de",
    auftrag: "Termin vereinbaren",
    kopf: "Hey, hier ist Hermes, dein KI-Assistent.",
    frage: "Wie kann ich dir helfen?",
    anlass: "Es geht um Folgendes: Termin vereinbaren.",
    drittSatz:
      "Hallo, hier ist Hermes. Es geht um Folgendes: Termin vereinbaren – ich bin der KI-Assistent von Jonas Beispiel, und ich fasse das Gespräch für Jonas zusammen.",
  },
  {
    sprache: "en",
    auftrag: "arrange an appointment",
    kopf: "Hey, it's Hermes, your AI assistant.",
    frage: "How can I help you?",
    anlass: "Here's what I'm calling about: arrange an appointment.",
    drittSatz:
      "Hello, this is Hermes. Here's what I'm calling about: arrange an appointment – I am the AI assistant of Jonas Beispiel, and I will summarise this conversation for Jonas.",
  },
  {
    sprache: "fr",
    auftrag: "prendre rendez-vous",
    kopf: "Salut, c'est Hermes, ton assistant IA.",
    frage: "Comment je peux t'aider ?",
    anlass: "Voici l'objet de mon appel : prendre rendez-vous.",
    drittSatz:
      "Bonjour, ici Hermes. Voici l'objet de mon appel : prendre rendez-vous – je suis l'assistant IA de Jonas Beispiel, et je résume cette conversation pour Jonas.",
  },
];

const GANZE_SAETZE = [
  { sprache: "de", auftrag: "Ich möchte dir die Ergebnisse der Analyse sagen." },
  { sprache: "en", auftrag: "I want to tell you the results of the analysis." },
  { sprache: "fr", auftrag: "je voudrais te dire les résultats de l'analyse." },
  { sprache: "de", auftrag: "Ergebnisse der Analyse mitteilen", anlass: "Es geht um Folgendes: Ergebnisse der Analyse mitteilen." },
];

const NUMMER_PRAEFIX = { de: "+4917139200", en: "+4477009001", fr: "+336123456" };
const NUMMER_STELLEN = 2;
let vergeben = 0;
const neueNummer = (sprache) => `${NUMMER_PRAEFIX[sprache]}${String((vergeben += 1)).padStart(NUMMER_STELLEN, "0")}`;

const zeilen = [];
const wartende = [];
const freigeschaltet = [];

function kunde(name, { vorname = OWNER_TEST_FIRST_NAME, hinterlegt = null } = {}) {
  zeilen.push({ name, tenant: { ownerName: OWNER, firstName: vorname, privateNumber: hinterlegt, ...kontingentSaat() } });
}

function ausgehend(name, fall, { frei = true, vorname, hinterlegt } = {}) {
  const ziel = neueNummer(fall.sprache);
  kunde(name, { vorname, hinterlegt: hinterlegt === undefined ? ziel : hinterlegt });
  if (frei) freigeschaltet.push(`t-${name}`);
  return { name, ziel, sprache: fall.sprache, auftrag: fall.auftrag, anlass: fall.anlass ?? fall.auftrag };
}

function eingehend(name, { sprache, callerIsOwner, vorname }) {
  kunde(name, { vorname });
  const bindung = String(wartende.length + 1).padStart(BINDUNG_LAENGE, "0");
  const callId = `call_3735_${name}`;
  const [anruf] = spawnSeedWartenderElCall({ callId, bindungsToken: bindung, answeredVorS: 2 }).calls;
  wartende.push({ ...anruf, tenantId: `t-${name}`, twilioSid: `v3:${name}`, language: sprache, callerIsOwner, maxDurationS: HOECHSTDAUER_S });
  return { name, bindung };
}

const [DEUTSCH] = SPRACHFAELLE;
const JE_SPRACHE = SPRACHFAELLE.map((fall) => ({
  fall,
  besitzer: ausgehend(`besitzer-${fall.sprache}`, fall),
  nichtFrei: ausgehend(`nichtfrei-${fall.sprache}`, fall, { frei: false }),
  platzhalter: ausgehend(`platzhalter-${fall.sprache}`, fall, { vorname: PLATZHALTER }),
  anrufer: eingehend(`anrufer-${fall.sprache}`, { sprache: fall.sprache, callerIsOwner: true }),
}));
const FREMDE_ZIELE = [
  { lage: "der Kunde hat eine andere Nummer hinterlegt", anruf: ausgehend("andere-nummer", DEUTSCH, { hinterlegt: neueNummer("de") }) },
  { lage: "der Kunde hat keine Nummer hinterlegt", anruf: ausgehend("keine-nummer", DEUTSCH, { hinterlegt: null }) },
];
const MIT_ANLASS = GANZE_SAETZE.map((fall, platz) => ({
  kopf: SPRACHFAELLE.find(({ sprache }) => sprache === fall.sprache).kopf,
  besitzer: ausgehend(`anlass-${platz}`, fall),
}));
const FREMDER_ANRUFER = eingehend("fremder", { sprache: "de", callerIsOwner: false });
const ANRUFER_OHNE_VORNAMEN = eingehend("ohne-vornamen", { sprache: "de", callerIsOwner: true, vorname: PLATZHALTER });

let srv;

before(async () => {
  const seed = aufbau(zeilen, { calls: wartende });
  srv = await starteHermesAufPglite({
    env: {
      ...BASIS_ENV,
      FAKE_ORIGINATE: "false",
      ...elInboundInitSpawnEnv(AGENT_ID),
      ...vorspannMandantenUmgebung(seed.tenants.map(({ id }) => id)),
      ELEVENLABS_OUTBOUND_ENABLED: "true",
      ELEVENLABS_RESULT_POLL_MS: "60000",
      OWNER_SELF_CALL_ENABLED: "true",
      OWNER_SELF_CALL_TENANT_IDS: freigeschaltet.join(","),
    },
    seed,
  });
});

after(() => srv?.stop());

async function beideLeitungenAuflegen(t, callId) {
  const zeilenZu = async (text) => (await srv.sql(text, [callId])).rows.length;
  await srv.warteBis(t, () => zeilenZu(EL_BEIN_SQL));
  await beinLegtAuf(srv, callId);
  await srv.warteBis(t, () => srv.vorspannAttrappe.pfade.includes(`/v2/calls/${elVon(callId)}/actions/hangup`));
  await beinLegtAuf(srv, callId, { vomElBein: true });
  await srv.warteBis(t, async () => (await zeilenZu(LEITUNGSPLATZ_SQL)) === 0);
}

async function gesagtNachAbheben(t, { name, ziel, sprache, auftrag, anlass }) {
  const { status, body } = await rufe(srv, name, { to: ziel, objective: auftrag, opening_sentence: anlass, language: sprache });
  assert.equal(status, HTTP_OK, JSON.stringify(body));
  t.after(() => beideLeitungenAuflegen(t, body.callId));
  const daten = await initInhaltAufPglite(srv, { callId: body.callId, agentId: AGENT_ID, signal: t.signal });
  assert.equal(daten.conversation_config_override.agent.first_message, "", "nach dem Vorspann ist die erste Nachricht des Agenten leer");
  assert.equal(daten.dynamic_variables.eroeffnung, "", "nach dem Vorspann hat der Agent keine Eröffnung mehr zu sprechen");
  return daten.dynamic_variables.eroeffnung_gesagt;
}

async function ersteNachricht({ name, bindung }) {
  const res = await abrufMitFrist(`${srv.localUrl}${INIT_PFAD}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [INIT_TOKEN_KOPF]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN,
    },
    body: JSON.stringify(initBindungsKoerper({ bindung, agentId: AGENT_ID, conversationId: `conv_3735_${name}` })),
  });
  const text = await res.text();
  assert.equal(res.status, HTTP_OK, text);
  const { agent } = JSON.parse(text).conversation_config_override;
  return agent.first_message;
}

for (const { fall, besitzer, nichtFrei, platzhalter, anrufer } of JE_SPRACHE) {
  const { sprache } = fall;
  test(`Besitzer-Anruf ausgehend (${sprache}): Hermes mit KI-Kennzeichnung, dann der Anlass, ohne Offenlegungs- und Transkriptions-Hinweis`, ZEITGRENZE, async (t) => {
    assert.equal(await gesagtNachAbheben(t, besitzer), `${fall.kopf} ${fall.anlass}`);
  });

  test(`Besitzer-Anruf ausgehend (${sprache}): ohne Eintrag auf der Allowlist gilt der volle Dritt-Satz`, ZEITGRENZE, async (t) => {
    assert.equal(await gesagtNachAbheben(t, nichtFrei), fall.drittSatz);
  });

  test(`Besitzer-Anruf ausgehend (${sprache}): ein Platzhalter als Vorname fällt auf den vollen Dritt-Satz zurück`, ZEITGRENZE, async (t) => {
    const gesagt = await gesagtNachAbheben(t, platzhalter);
    assert.ok(!gesagt.includes("{{"), gesagt);
    assert.ok(!gesagt.startsWith(fall.kopf), gesagt);
    assert.match(gesagt, /Hermes/);
    assert.ok(gesagt.includes(OWNER), gesagt);
  });

  test(`Besitzer-Anruf eingehend (${sprache}): Hermes, KI-Kennzeichnung und Frage, kein Transkriptions-Hinweis`, ZEITGRENZE, async () => {
    assert.equal(await ersteNachricht(anrufer), `${fall.kopf} ${fall.frage}`);
  });
}

for (const { lage, anruf } of FREMDE_ZIELE) {
  test(`Anruf eines freigeschalteten Kunden an eine fremde Nummer: ${lage}, der Angerufene hört den vollen Dritt-Satz`, ZEITGRENZE, async (t) => {
    assert.equal(await gesagtNachAbheben(t, anruf), DEUTSCH.drittSatz);
  });
}

for (const { kopf, besitzer } of MIT_ANLASS) {
  test(`Besitzer-Anruf ausgehend (${besitzer.sprache}): der Anlass steht wörtlich nach der Begrüßung (${besitzer.anlass})`, ZEITGRENZE, async (t) => {
    assert.equal(await gesagtNachAbheben(t, besitzer), `${kopf} ${besitzer.anlass}`);
  });
}

test("Fremder Anrufer eingehend: der Hinweis auf Transkription und Zusammenfassung bleibt Pflicht", ZEITGRENZE, async () => {
  assert.equal(
    await ersteNachricht(FREMDER_ANRUFER),
    "Hallo, hier ist der KI-Assistent von Jonas Beispiel. Das Gespräch wird transkribiert und zusammengefasst. Wie kann ich helfen?",
  );
});

test("Besitzer-Anruf eingehend: ein Platzhalter als Vorname ergibt nie die Besitzer-Eröffnung", ZEITGRENZE, async () => {
  const erster = await ersteNachricht(ANRUFER_OHNE_VORNAMEN);
  assert.ok(!erster.startsWith("Hey, hier ist Hermes"));
  assert.ok(!erster.includes("{{"));
});
