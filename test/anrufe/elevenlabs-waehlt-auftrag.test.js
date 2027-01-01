import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { mandantenTokenFuer } from "../gemeinsam/mandanten-token.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { AGENT_DATEIEN, templatePlaceholderNames } from "../helpers/el-vorlage-variablen.mjs";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { mcpPost, readToolResult, seedCall, toolCall } from "../helpers.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbankBisAbbruch } from "../pg-helpers.js";
import { JE_AUFTRAG_EINE_EIGENE, NEUER_WEG, neuerAnfang, neuesZiel, PRIVATE_NUMMER, starteHermes, WERKZEUG_GEHEIMNIS } from "./elevenlabs-waehlt-hermes.js";

const ZEITGRENZE = { timeout: 120_000 };
const STIMME = "cqPdIo76zSHFDcSZpFov";
const VERGLEICHSANRUF = "call_vergleich_9974";
const VERGLEICHSGESPRAECH = "conv_vergleich_9974";

const PAUSE_NACH_DER_ANNAHME = [
  `CREATE FUNCTION pause_nach_annahme() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $f$ BEGIN
     INSERT INTO platform_anrufpause (id, an) VALUES (1, true) ON CONFLICT (id) DO UPDATE SET an = true;
     RETURN NULL; END $f$`,
  "CREATE TRIGGER pause_nach_annahme AFTER INSERT ON call FOR EACH ROW EXECUTE FUNCTION pause_nach_annahme()",
];

const PAUSE_WIEDER_WEG = ["DROP TRIGGER pause_nach_annahme ON call", "UPDATE platform_anrufpause SET an = false"];

const vergleich = seedCall({
  id: VERGLEICHSANRUF,
  provider: "telnyx",
  costProfile: "telnyx_outbound_el_convai",
  answeredAt: isoVor(5),
  startedAt: isoVor(5),
  maxDurationS: 3600,
  elevenlabsConversationId: VERGLEICHSGESPRAECH,
});
const naechsteAuftragsantworten = [];
const { srv: hermes, anbieter } = await starteHermes(dateiKontext(), {
  env: { ...NEUER_WEG, ELEVENLABS_RESULT_POLL_MS: "1000", FRISTEN_TAKT_MS: "50" },
  gespraechskennung: JE_AUFTRAG_EINE_EIGENE,
  startantwort: async () => naechsteAuftragsantworten.shift(),
  calls: [vergleich],
});

beforeEach(() => neuerAnfang(hermes));

async function platziere(srv, to) {
  const auftrag = { to, objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren.", language: "de" };
  return readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("place_call", auftrag)));
}

async function platziereErfolgreich(srv, to) {
  const ergebnis = await platziere(srv, to);
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  return ergebnis.structuredContent;
}

const anrufAn = async (srv, to) => (await srv.leseSpeicher()).calls.find((call) => call.to === to);

const auftraegeAn = (ziel, beim = anbieter) => beim.elevenLabsAuftraege().filter(({ to_number: an }) => an === ziel);

const beimAnbieter = (beim, ziel) => ({
  auftraegeAnElevenLabs: auftraegeAn(ziel, beim).length,
  wahlenBeiTelnyx: beim.telnyxWahlen().filter(({ to }) => to === ziel).length,
  sprachausgaben: beim.sprachausgaben(),
});

test("Wählt ElevenLabs, bekommt es für place_call genau einen Auftrag mit Nummern, Sprache, Stimme, allen Variablen, der Höchstdauer des Betreibers von 7200 Sekunden und dem vollen ersten Satz, und Telnyx wird nicht zum Wählen beauftragt", ZEITGRENZE, async () => {
  const ziel = neuesZiel();

  await platziereErfolgreich(hermes, ziel);

  assert.deepEqual(beimAnbieter(anbieter, ziel), { auftraegeAnElevenLabs: 1, wahlenBeiTelnyx: 0, sprachausgaben: 0 });
  const [{ conversation_initiation_client_data: inhalt, ...auftrag }] = auftraegeAn(ziel);
  assert.deepEqual(auftrag, {
    agent_id: "agent_9974",
    agent_phone_number_id: "phnum_eigen_9974",
    to_number: ziel,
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
    conversation: { max_duration_seconds: 7200 },
  });
  const variablen = inhalt.dynamic_variables;
  assert.deepEqual([...templatePlaceholderNames(AGENT_DATEIEN)].filter((name) => !Object.hasOwn(variablen, name)), [], "diese Variablen der Agenten und Werkzeuge fehlen im Auftrag");
  assert.equal(variablen.tenant_token, mandantenTokenFuer({ geheimnis: WERKZEUG_GEHEIMNIS, mandant: BOOTSTRAP_TENANT_ID }));
  assert.equal(Object.hasOwn(inhalt, "environment"), false, "außerhalb von Staging nennt der Auftrag keine Umgebung");
});

test("Wählt ElevenLabs die bestätigte eigene Nummer des Kunden an, beginnt der Agent mit der direkten Anrede samt KI-Hinweis", ZEITGRENZE, async () => {
  await platziereErfolgreich(hermes, PRIVATE_NUMMER);

  assert.deepEqual(
    auftraegeAn(PRIVATE_NUMMER).map(({ conversation_initiation_client_data: inhalt }) => inhalt.conversation_config_override.agent.first_message),
    ["Hey, hier ist Hermes, dein KI-Assistent. Es geht um Folgendes: Termin vereinbaren."],
  );
});

test("Nimmt ElevenLabs den Auftrag an, steht die Gesprächskennung am laufenden Anruf, und Hermes fragt dieses Gespräch nicht ab", ZEITGRENZE, async (t) => {
  const ziel = neuesZiel();
  naechsteAuftragsantworten.push({ status: 200, koerper: { success: true, message: "Success", conversation_id: "conv_angenommen", sip_call_id: "sip_1" } });

  const antwort = await platziereErfolgreich(hermes, ziel);

  const { id, status, elevenlabsConversationId } = await anrufAn(hermes, ziel);
  assert.deepEqual({ id, status }, { id: antwort.call_id, status: "active" });
  assert.equal(elevenlabsConversationId, "conv_angenommen");
  assert.equal(antwort.status, "dialing");

  await setzeFrist(hermes.sql, { callId: VERGLEICHSANRUF, art: "abfrage", inZeit: "-1 hour" });
  for (const abfragen of [1, 2, 3]) {
    await uhrVorstellen(hermes, 2_000);
    await hermes.warteBis(t, () => anbieter.gespraechsabfragen(VERGLEICHSGESPRAECH) >= abfragen, [anbieter.ereignisse]);
    await hermes.hintergrund.abwarten();
  }
  assert.equal(anbieter.gespraechsabfragen("conv_angenommen"), 0, "das Vergleichsgespräch der heutigen Methode wurde dreimal abgefragt, conv_angenommen darf nie abgefragt werden");
});

test("Kann Hermes die Gesprächskennung nicht speichern, nachdem ElevenLabs den Auftrag angenommen hat, läuft der Anruf weiter, und ElevenLabs bekommt keinen zweiten Auftrag", ZEITGRENZE, async (t) => {
  const ziel = neuesZiel();
  const stoerung = await stoereDatenbank(t, hermes.sql, { tabelle: "call", bei: "UPDATE", wenn: `NEW.to_e164 = '${ziel}' AND NEW.elevenlabs_conversation_id IS NOT NULL` });

  const antwort = await platziereErfolgreich(hermes, ziel);
  await stoerung.beheben();

  const { id, status, elevenlabsConversationId } = await anrufAn(hermes, ziel);
  assert.deepEqual({ id, status, kennung: elevenlabsConversationId ?? null }, { id: antwort.call_id, status: "active", kennung: null });
  assert.equal(auftraegeAn(ziel).length, 1, "Aufträge an ElevenLabs");
});

test("Werden ausgehende Anrufe nach der Annahme, aber vor der Wahl gesperrt, bekommt kein Anbieter einen Auftrag, und der Anruf endet", ZEITGRENZE, async (t) => {
  const ziel = neuesZiel();
  t.after(async () => {
    for (const anweisung of PAUSE_WIEDER_WEG) await hermes.sql(anweisung);
  });
  for (const anweisung of PAUSE_NACH_DER_ANNAHME) await hermes.sql(anweisung);

  const ergebnis = await platziere(hermes, ziel);

  assert.equal(ergebnis.isError, true, JSON.stringify(ergebnis));
  assert.deepEqual(beimAnbieter(anbieter, ziel), { auftraegeAnElevenLabs: 0, wahlenBeiTelnyx: 0, sprachausgaben: 0 });
  assert.equal((await anrufAn(hermes, ziel)).status, "failed");
});

test("Lässt sich der Auftrag an ElevenLabs nicht vorbereiten, weil kein Agent eingetragen ist, wird niemand angerufen, und der Anruf endet als nicht gewählt", ZEITGRENZE, async (t) => {
  const ziel = neuesZiel();
  const { srv, anbieter: ohneAgent } = await starteHermes(t, { env: { ...NEUER_WEG, ELEVENLABS_AGENT_ID: "" } });

  const ergebnis = await platziere(srv, ziel);

  assert.equal(ergebnis.isError, true, JSON.stringify(ergebnis));
  assert.deepEqual(beimAnbieter(ohneAgent, ziel), { auftraegeAnElevenLabs: 0, wahlenBeiTelnyx: 0, sprachausgaben: 0 });
  const { status, failureReason } = await anrufAn(srv, ziel);
  assert.deepEqual({ status, failureReason }, { status: "failed", failureReason: "not-placed:auftrag-nicht-vorbereitet" });
});

test("Lässt sich der Auftrag vor dem Wählen nicht speichern, wird niemand angerufen, und der Anruf endet als nicht gewählt", ZEITGRENZE, async (t) => {
  const ziel = neuesZiel();
  const stoerung = await stoereDatenbank(t, hermes.sql, { tabelle: "anrufstart_marker", bei: "INSERT" });

  const ergebnis = await platziere(hermes, ziel);
  await stoerung.beheben();

  assert.equal(ergebnis.isError, true, JSON.stringify(ergebnis));
  assert.deepEqual(beimAnbieter(anbieter, ziel), { auftraegeAnElevenLabs: 0, wahlenBeiTelnyx: 0, sprachausgaben: 0 });
  const { status, failureReason } = await anrufAn(hermes, ziel);
  assert.deepEqual({ status, failureReason }, { status: "failed", failureReason: "not-placed:auftrag-nicht-vorbereitet" });
});

test("Mit einem unbekannten Wert in OUTBOUND_WEG startet Hermes nicht und nennt die erlaubten Werte", ZEITGRENZE, async () => {
  const { code, output } = await starteHermesAufTestdatenbankBisAbbruch({ env: { OUTBOUND_WEG: "quatsch" } });

  assert.equal(code, 1);
  assert.match(output, /OUTBOUND_WEG="quatsch" ist unbekannt \(gueltig: telnyx_vorspann\|elevenlabs\)/);
});
