import assert from "node:assert/strict";
import { test } from "node:test";

import { mandantenTokenFuer } from "../gemeinsam/mandanten-token.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { AGENT_DATEIEN, templatePlaceholderNames } from "../helpers/el-vorlage-variablen.mjs";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { makeTelnyxSigner, mcpPost, readToolResult, seedCall, seedState, toolCall } from "../helpers.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite, starteHermesAufPgliteBisAbbruch } from "../pg-helpers.js";
import { vorspannUmgebung } from "./el-bein-attrappe.js";
import { starteAnrufstartAttrappe } from "./elevenlabs-anrufstart-attrappe.js";

const ZEITGRENZE = { timeout: 120_000 };
const EIGENE_NUMMER = "+4915112997400";
const DRITTER = "+4915112997411";
const PRIVATE_NUMMER = "+4915112997422";
const WERKZEUG_GEHEIMNIS = "werkzeug-geheimnis-9974";
const STIMME = "cqPdIo76zSHFDcSZpFov";
const VERGLEICHSANRUF = "call_vergleich_9974";
const VERGLEICHSGESPRAECH = "conv_vergleich_9974";
const NEUER_WEG = { OUTBOUND_WEG: "elevenlabs", TELNYX_SIP_TRUNK_CONNECTION_ID: "trunk_9974" };

const PAUSE_NACH_DER_ANNAHME = [
  `CREATE FUNCTION pause_nach_annahme() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $f$ BEGIN
     INSERT INTO platform_anrufpause (id, an) VALUES (1, true) ON CONFLICT (id) DO UPDATE SET an = true;
     RETURN NULL; END $f$`,
  "CREATE TRIGGER pause_nach_annahme AFTER INSERT ON call FOR EACH ROW EXECUTE FUNCTION pause_nach_annahme()",
];

async function starteHermes(t, { env, calls = [] }) {
  const anbieter = await starteAnrufstartAttrappe({ t, gespraechskennung: "conv_1" });
  t.after(() => anbieter.schliessen());
  const srv = await starteHermesAufPglite({
    env: {
      ...vorspannUmgebung({ attrappe: anbieter, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung: "9974" }),
      ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
      ELEVENLABS_TOOL_TOKEN: WERKZEUG_GEHEIMNIS,
      ...env,
    },
    seed: seedState({
      tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel", firstName: "Jonas", privateNumber: PRIVATE_NUMMER }],
      calls,
    }),
    ownerNumber: { e164: EIGENE_NUMMER, provider: "telnyx", providerAgentPhoneNumberId: "phnum_eigen_9974" },
  });
  t.after(() => srv.stop());
  return { srv, anbieter };
}

async function platziere(srv, to = DRITTER) {
  const auftrag = { to, objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren.", language: "de" };
  return readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("place_call", auftrag)));
}

async function platziereErfolgreich(srv, to) {
  const ergebnis = await platziere(srv, to);
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  return ergebnis.structuredContent;
}

const anrufAn = async (srv, to) => (await srv.leseSpeicher()).calls.find((call) => call.to === to);

const startinhalte = (anbieter) => anbieter.elevenLabsAuftraege().map((auftrag) => auftrag.conversation_initiation_client_data);

const beimAnbieter = (anbieter) => ({
  auftraegeAnElevenLabs: anbieter.elevenLabsAuftraege().length,
  wahlenBeiTelnyx: anbieter.telnyxWahlen().length,
  sprachausgaben: anbieter.sprachausgaben(),
});

test("Wählt ElevenLabs, bekommt es für place_call genau einen Auftrag mit Nummern, Sprache, Stimme, allen Variablen und dem vollen ersten Satz, und Telnyx wird nicht zum Wählen beauftragt", ZEITGRENZE, async (t) => {
  const { srv, anbieter } = await starteHermes(t, { env: NEUER_WEG });

  await platziereErfolgreich(srv);

  assert.deepEqual(beimAnbieter(anbieter), { auftraegeAnElevenLabs: 1, wahlenBeiTelnyx: 0, sprachausgaben: 0 });
  const [{ conversation_initiation_client_data: inhalt, ...auftrag }] = anbieter.elevenLabsAuftraege();
  assert.deepEqual(auftrag, {
    agent_id: "agent_9974",
    agent_phone_number_id: "phnum_eigen_9974",
    to_number: DRITTER,
    async: true,
    telephony_call_config: { ringing_timeout_secs: 75 },
  });
  assert.deepEqual(inhalt.conversation_config_override, {
    agent: {
      language: "de",
      first_message:
        "Hallo, hier ist Hermes. Es geht um Folgendes: Termin vereinbaren – ich bin der KI-Assistent von Jonas Beispiel, und ich fasse das Gespräch für Jonas zusammen.",
    },
    tts: { voice_id: STIMME },
  });
  const variablen = inhalt.dynamic_variables;
  assert.deepEqual([...templatePlaceholderNames(AGENT_DATEIEN)].filter((name) => !Object.hasOwn(variablen, name)), [], "diese Variablen der Agenten und Werkzeuge fehlen im Auftrag");
  assert.equal(variablen.tenant_token, mandantenTokenFuer({ geheimnis: WERKZEUG_GEHEIMNIS, mandant: BOOTSTRAP_TENANT_ID }));
  assert.equal(Object.hasOwn(inhalt, "environment"), false, "außerhalb von Staging nennt der Auftrag keine Umgebung");
});

test("Wählt ElevenLabs die bestätigte eigene Nummer des Kunden an, beginnt der Agent mit der direkten Anrede samt KI-Hinweis", ZEITGRENZE, async (t) => {
  const { srv, anbieter } = await starteHermes(t, { env: NEUER_WEG });

  await platziereErfolgreich(srv, PRIVATE_NUMMER);

  assert.deepEqual(
    startinhalte(anbieter).map(({ conversation_config_override: override }) => override.agent.first_message),
    ["Hey, hier ist Hermes, dein KI-Assistent. Es geht um Folgendes: Termin vereinbaren."],
  );
});

test("Auf Staging nennt der Auftrag an ElevenLabs die Umgebung staging", ZEITGRENZE, async (t) => {
  const { srv, anbieter } = await starteHermes(t, { env: { ...NEUER_WEG, ELEVENLABS_ENVIRONMENT: "staging" } });

  await platziereErfolgreich(srv);

  assert.deepEqual(
    startinhalte(anbieter).map(({ environment }) => environment),
    ["staging"],
  );
});

test("Nimmt ElevenLabs den Auftrag an, steht die Gesprächskennung am laufenden Anruf, und Hermes fragt dieses Gespräch nicht ab", ZEITGRENZE, async (t) => {
  const vergleich = seedCall({
    id: VERGLEICHSANRUF,
    provider: "telnyx",
    costProfile: "telnyx_outbound_el_convai",
    answeredAt: isoVor(5),
    startedAt: isoVor(5),
    maxDurationS: 3600,
    elevenlabsConversationId: VERGLEICHSGESPRAECH,
  });
  const { srv, anbieter } = await starteHermes(t, {
    env: { ...NEUER_WEG, ELEVENLABS_RESULT_POLL_MS: "1000", FRISTEN_TAKT_MS: "50" },
    calls: [vergleich],
  });
  await uhrAnhalten(srv);

  const antwort = await platziereErfolgreich(srv);

  const { id, status, elevenlabsConversationId } = await anrufAn(srv, DRITTER);
  assert.deepEqual({ id, status, elevenlabsConversationId }, { id: antwort.call_id, status: "active", elevenlabsConversationId: "conv_1" });
  assert.equal(antwort.status, "dialing");

  await setzeFrist(srv.sql, { callId: VERGLEICHSANRUF, art: "abfrage", inZeit: "-1 hour" });
  for (const abfragen of [1, 2, 3]) {
    await uhrVorstellen(srv, 2_000);
    await srv.warteBis(t, () => anbieter.gespraechsabfragen(VERGLEICHSGESPRAECH) >= abfragen, [anbieter.ereignisse]);
  }
  assert.equal(anbieter.gespraechsabfragen("conv_1"), 0, "das Vergleichsgespräch der heutigen Methode wurde dreimal abgefragt, conv_1 darf nie abgefragt werden");
});

test("Werden ausgehende Anrufe nach der Annahme, aber vor der Wahl gesperrt, bekommt kein Anbieter einen Auftrag, und der Anruf endet", ZEITGRENZE, async (t) => {
  const { srv, anbieter } = await starteHermes(t, { env: NEUER_WEG });
  for (const anweisung of PAUSE_NACH_DER_ANNAHME) await srv.sql(anweisung);

  const ergebnis = await platziere(srv);

  assert.equal(ergebnis.isError, true, JSON.stringify(ergebnis));
  assert.deepEqual(beimAnbieter(anbieter), { auftraegeAnElevenLabs: 0, wahlenBeiTelnyx: 0, sprachausgaben: 0 });
  assert.equal((await anrufAn(srv, DRITTER)).status, "failed");
});

test("Lässt sich der Auftrag an ElevenLabs nicht vorbereiten, weil kein Agent eingetragen ist, wird niemand angerufen, und der Anruf endet als nicht gewählt", ZEITGRENZE, async (t) => {
  const { srv, anbieter } = await starteHermes(t, { env: { ...NEUER_WEG, ELEVENLABS_AGENT_ID: "" } });

  const ergebnis = await platziere(srv);

  assert.equal(ergebnis.isError, true, JSON.stringify(ergebnis));
  assert.deepEqual(beimAnbieter(anbieter), { auftraegeAnElevenLabs: 0, wahlenBeiTelnyx: 0, sprachausgaben: 0 });
  const { status, failureReason } = await anrufAn(srv, DRITTER);
  assert.deepEqual({ status, failureReason }, { status: "failed", failureReason: "not-placed:auftrag-nicht-vorbereitet" });
});

test("Mit FAKE_ORIGINATE wählt auch der neue Weg niemanden an, der Anruf bekommt eine erfundene Gesprächskennung", ZEITGRENZE, async (t) => {
  const { srv, anbieter } = await starteHermes(t, { env: { ...NEUER_WEG, FAKE_ORIGINATE: "true", SKIP_TWILIO_SIGNATURE_CHECK: "true" } });

  await platziereErfolgreich(srv);

  assert.deepEqual(beimAnbieter(anbieter), { auftraegeAnElevenLabs: 0, wahlenBeiTelnyx: 0, sprachausgaben: 0 });
  const { elevenlabsConversationId } = await anrufAn(srv, DRITTER);
  assert.equal(typeof elevenlabsConversationId, "string", `Gesprächskennung am Anruf: ${elevenlabsConversationId}`);
});

test("Ohne OUTBOUND_WEG wählt Telnyx wie bisher, und ElevenLabs bekommt keinen Auftrag zum Anruf", ZEITGRENZE, async (t) => {
  const { srv, anbieter } = await starteHermes(t, { env: { TELNYX_SIP_TRUNK_CONNECTION_ID: "trunk_9974" } });

  await platziereErfolgreich(srv);

  assert.deepEqual(beimAnbieter(anbieter), { auftraegeAnElevenLabs: 0, wahlenBeiTelnyx: 1, sprachausgaben: 1 });
});

test("Mit einem unbekannten Wert in OUTBOUND_WEG startet Hermes nicht und nennt die erlaubten Werte", ZEITGRENZE, async () => {
  const { code, output } = await starteHermesAufPgliteBisAbbruch({ env: { OUTBOUND_WEG: "quatsch" } });

  assert.equal(code, 1);
  assert.match(output, /OUTBOUND_WEG="quatsch" ist unbekannt \(gueltig: telnyx_vorspann\|elevenlabs\)/);
});
