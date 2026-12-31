import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { BEGRUESSUNG_BESTAND, begruessungAus, besitzerEroeffnung } from "../../src/i18n/eingang.ts";
import { EL_INBOUND_ACCESS_BOOT_ENV, OWNER_TEST_FIRST_NAME, OWNER_TEST_LAST_NAME } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { BASIS_ENV, aufbau, rufe } from "../helpers/ausgehende-sperren.js";
import { elInboundInitSpawnEnv, initBindungsKoerper, spawnSeedWartenderElCall } from "../_iel-inbound-harness.js";
import { initInhaltAufTestdatenbank } from "./init-inhalt-testdatenbank.js";

const { de: DEUTSCH, fr: FRANZOESISCH } = BEGRUESSUNG_BESTAND.vorbefuellt;
const ENGLISCH = null;

for (const { fall, texte, vorname, satz } of [
  { fall: "deutsch", texte: DEUTSCH, vorname: "Jonas", satz: "Hey, hier ist Hermes, dein KI-Assistent." },
  { fall: "englisch", texte: ENGLISCH, vorname: "Jonas", satz: "Hey, it's Hermes, your AI assistant." },
  { fall: "französisch", texte: FRANZOESISCH, vorname: "Jonas", satz: "Salut, c'est Hermes, ton assistant IA." },
])
  test(`Den Kunden selbst begrüßt Hermes direkt und sagt, dass eine KI spricht: ${fall}`, () => {
    assert.equal(besitzerEroeffnung(begruessungAus(texte), vorname), satz);
  });

for (const { fall, vorname } of [
  { fall: "leer", vorname: "" },
  { fall: "nur Leerraum", vorname: "  " },
  { fall: "ein Platzhalter", vorname: "{{owner_name}}" },
  { fall: "kein Text", vorname: null },
])
  test(`Ohne brauchbaren Vornamen gibt es keine direkte Begrüßung: ${fall}`, () => {
    assert.equal(besitzerEroeffnung(begruessungAus(DEUTSCH), vorname), "");
  });

const HTTP_OK = 200;
const ZEITGRENZE = { timeout: 120_000 };
const HOECHSTDAUER_S = 7200;
const GENUG_ELEVENLABS_PLAETZE = "100";
const PLATZHALTER = "{{owner_name}}";
const INIT_PFAD = "/webhooks/elevenlabs/init";
const INIT_TOKEN_KOPF = "x-hermes-init-token";
const AGENT_ID = "agent_3735_besitzer";
const BINDUNG_LAENGE = 32;

const EIGENE_NUMMER = "+491713920001";
const ANDERE_NUMMER = "+491713920002";
const SATZ_AN_FREMDE =
  "Hallo, hier ist der KI-Assistent von Jonas Beispiel. Das Gespräch wird transkribiert und zusammengefasst. Wie kann ich helfen?";

const AUSGEHEND = [
  {
    name: "eigene-nummer",
    fall: "Hermes ruft die hinterlegte Nummer des Kunden an: Es begrüßt ihn direkt als KI und nennt dann den Anlass",
    hinterlegt: EIGENE_NUMMER,
    gesagt: "Hey, hier ist Hermes, dein KI-Assistent. Es geht um Folgendes: Termin vereinbaren.",
  },
  {
    name: "platzhalter",
    fall: "Hermes ruft die hinterlegte Nummer an, der Vorname ist ein Platzhalter: Es sagt den vollen Satz für Dritte",
    hinterlegt: EIGENE_NUMMER,
    vorname: PLATZHALTER,
    gesagt:
      "Hallo, hier ist Hermes. Es geht um Folgendes: Termin vereinbaren – ich bin der KI-Assistent von Jonas Beispiel, und ich fasse das Gespräch für meinen Auftraggeber zusammen.",
  },
  {
    name: "andere-nummer",
    fall: "Der Kunde hat eine andere Nummer hinterlegt: Der Angerufene hört den vollen Satz für Dritte",
    hinterlegt: ANDERE_NUMMER,
    gesagt:
      "Hallo, hier ist Hermes. Es geht um Folgendes: Termin vereinbaren – ich bin der KI-Assistent von Jonas Beispiel, und ich fasse das Gespräch für Jonas zusammen.",
  },
  {
    name: "keine-nummer",
    fall: "Der Kunde hat keine Nummer hinterlegt: Der Angerufene hört den vollen Satz für Dritte",
    hinterlegt: null,
    gesagt:
      "Hallo, hier ist Hermes. Es geht um Folgendes: Termin vereinbaren – ich bin der KI-Assistent von Jonas Beispiel, und ich fasse das Gespräch für Jonas zusammen.",
  },
];

const EINGEHEND = [
  {
    name: "kunde-ruft-an",
    fall: "Der Kunde ruft selbst an: Hermes begrüßt ihn direkt als KI und fragt, wie es helfen kann",
    callerIsOwner: true,
    ersterSatz: "Hey, hier ist Hermes, dein KI-Assistent. Wie kann ich dir helfen?",
  },
  { name: "fremder-ruft-an", fall: "Ein Fremder ruft an: Hermes sagt, dass eine KI spricht und das Gespräch transkribiert wird", callerIsOwner: false, ersterSatz: SATZ_AN_FREMDE },
  {
    name: "platzhalter-ruft-an",
    fall: "Der Kunde ruft selbst an, sein Vorname ist ein Platzhalter: Er hört den vollen Satz für Fremde",
    callerIsOwner: true,
    vorname: PLATZHALTER,
    ersterSatz: SATZ_AN_FREMDE,
  },
].map((zeile, platz) => ({ ...zeile, bindung: String(platz + 1).padStart(BINDUNG_LAENGE, "0") }));

const kunde = ({ name, vorname = OWNER_TEST_FIRST_NAME, hinterlegt = null }) => ({
  name,
  tenant: { ownerName: `${OWNER_TEST_FIRST_NAME} ${OWNER_TEST_LAST_NAME}`, firstName: vorname, privateNumber: hinterlegt, ...kontingentSaat() },
});

function wartenderAnruf({ name, bindung, callerIsOwner }) {
  const [anruf] = spawnSeedWartenderElCall({ callId: `call_3735_${name}`, bindungsToken: bindung, answeredVorS: 2 }).calls;
  return { ...anruf, tenantId: `t-${name}`, twilioSid: `v3:${name}`, language: "de", callerIsOwner, maxDurationS: HOECHSTDAUER_S };
}

describe("Erster Satz am Telefon", () => {
  let srv;

  before(async () => {
    const seed = aufbau([...AUSGEHEND, ...EINGEHEND].map(kunde), { calls: EINGEHEND.map(wartenderAnruf) });
    srv = await starteHermesAufTestdatenbank({
      env: {
        ...BASIS_ENV,
        FAKE_ORIGINATE: "false",
        ...elInboundInitSpawnEnv(AGENT_ID),
        ...vorspannMandantenUmgebung(seed.tenants.map(({ id }) => id)),
        ELEVENLABS_OUTBOUND_ENABLED: "true",
        ELEVENLABS_RESULT_POLL_MS: "60000",
        ELEVENLABS_PLAETZE: GENUG_ELEVENLABS_PLAETZE,
      },
      seed,
    });
  }, ZEITGRENZE);

  after(() => srv?.stop());

  for (const { name, fall, gesagt } of AUSGEHEND)
    test(fall, ZEITGRENZE, async (t) => {
      const auftrag = { to: EIGENE_NUMMER, objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren.", language: "de" };
      const { status, body } = await rufe(srv, name, auftrag);
      assert.equal(status, HTTP_OK, JSON.stringify(body));
      const daten = await initInhaltAufTestdatenbank(srv, { callId: body.callId, agentId: AGENT_ID, signal: t.signal });
      assert.equal(daten.dynamic_variables.eroeffnung_gesagt, gesagt);
      assert.equal(daten.conversation_config_override.agent.first_message, "", "der Agent wiederholt die Begrüßung nicht als erste Nachricht");
      assert.equal(daten.dynamic_variables.eroeffnung, "", "der Agent hat keine Eröffnung mehr zu sprechen");
    });

  for (const { name, fall, bindung, ersterSatz } of EINGEHEND)
    test(fall, ZEITGRENZE, async () => {
      const antwort = await abrufMitFrist(`${srv.localUrl}${INIT_PFAD}`, {
        method: "POST",
        headers: { "content-type": "application/json", [INIT_TOKEN_KOPF]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
        body: JSON.stringify(initBindungsKoerper({ bindung, agentId: AGENT_ID, conversationId: `conv_3735_${name}` })),
      });
      const text = await antwort.text();
      assert.equal(antwort.status, HTTP_OK, text);
      const { conversation_config_override: gespraech } = JSON.parse(text);
      assert.equal(gespraech.agent.first_message, ersterSatz);
    });
});
