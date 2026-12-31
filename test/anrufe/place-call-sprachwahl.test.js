import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { assertEroeffnungGeprueft } from "../../src/elevenlabs/eroeffnungs-waechter.ts";
import { TELNYX_TEST_PEER_NUMBER, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { initInhaltAufTestdatenbank } from "./init-inhalt-testdatenbank.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;

const OBJECTIVE = "Termin vereinbaren (P4a)";
const FR_TARGET = "+33612345678";

const ANZAHL_ANRUFE = 5;
const mandanten = vorspannMandanten({ kennung: "sprachwahl", anzahl: ANZAHL_ANRUFE, angaben: { ownerName: "Erika Beispiel" } });
let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbank({
    env: { ELEVENLABS_OUTBOUND_ENABLED: "true", ...mandanten.env },
    seed: seedState(mandanten.saat),
  });
});

after(() => srv?.stop());

const eroeffnungssatzFuer = (language) =>
  language === "fr" ? `Voici l'objet de mon appel : ${OBJECTIVE}.` : `Es geht um Folgendes: ${OBJECTIVE}.`;

function placeCall(kunde, { to = TELNYX_TEST_PEER_NUMBER, language } = {}) {
  return abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...kunde.kopf },
    body: JSON.stringify({
      to,
      objective: OBJECTIVE,
      opening_sentence: eroeffnungssatzFuer(language),
      ...(language === undefined ? {} : { language }),
    }),
  });
}

async function rufeAn(kunde, optionen) {
  const res = await placeCall(kunde, optionen);
  const antwort = await res.text();
  assert.equal(res.status, HTTP_OK, antwort);
  return JSON.parse(antwort).callId;
}

const vorspannInit = async (kunde, optionen) => initInhaltAufTestdatenbank(srv, { callId: await rufeAn(kunde, optionen) });

const anrufeVon = async (kunde) => (await srv.leseSpeicher()).calls.filter(({ tenantId }) => tenantId === kunde.id);
const sprachenDerAnrufe = async (kunde) => (await anrufeVon(kunde)).map(({ language }) => language);

const wahlenVon = (kunde) => srv.vorspannAttrappe.waehlaufrufe.filter(({ from }) => from === kunde.e164);

describe("P4a-A: der Sprachwunsch ueber die echte HTTP-Route", () => {
  it("P4a-A1: language:'fr' auf ein DE-Ziel -> 200, der Anruf und das Gespraech sind franzoesisch, auch die Offenlegung", async () => {
    const kunde = mandanten.naechster();
    const callId = await rufeAn(kunde, { language: "fr" });
    assert.equal(wahlenVon(kunde).length, 1);
    const inhalt = await initInhaltAufTestdatenbank(srv, { callId });
    assert.deepEqual(await sprachenDerAnrufe(kunde), ["fr"]);
    assert.equal(inhalt.conversation_config_override.agent.language, "fr");
    const eroeffnung = inhalt.dynamic_variables.eroeffnung_gesagt;
    assert.match(eroeffnung, /assistant IA/, "die Offenlegung nennt die KI auf franzoesisch");
    assert.doesNotMatch(eroeffnung, /KI-Assistent/, "die Offenlegung ist nicht deutsch");
  });

  it("P4a-A3: 'zz9' und 'p' werden mit 400 invalid_language abgelehnt - kein Datensatz, keine Wahl", async () => {
    const kunde = mandanten.naechster();
    for (const code of ["zz9", "p"]) {
      const res = await placeCall(kunde, { language: code });
      assert.equal(res.status, HTTP_BAD_REQUEST, `code=${code}`);
      assert.equal((await res.json()).code, "invalid_language");
    }
    assert.equal((await anrufeVon(kunde)).length, 0);
    assert.equal(wahlenVon(kunde).length, 0);
  });

  it("P4a-A5: ohne language, DE-Ziel -> call.language=en, agent.language=en, der Agent wiederholt die Eroeffnung nicht", async () => {
    const kunde = mandanten.naechster();
    const inhalt = await vorspannInit(kunde);
    assert.deepEqual(await sprachenDerAnrufe(kunde), ["en"], "ein Anruf ohne language wird auf Englisch angelegt");
    assert.equal(inhalt.conversation_config_override.agent.language, "en", "ein Anruf ohne language startet an ElevenLabs auf Englisch");
    assert.equal(inhalt.conversation_config_override.agent.first_message, "", "nach dem Vorspann ist die erste Nachricht des Agenten leer");
    assert.equal(inhalt.dynamic_variables.eroeffnung, "", "nach dem Vorspann traegt die Eroeffnungsvariable keinen Satz");
  });
});

describe("Anrufabfrage: gewaehlte Sprache und Rueckfall sind unterscheidbar", () => {
  it("GET /api/calls/:id meldet languageExplicit nur, wenn der Auftrag eine Sprache nannte", async () => {
    const spracheDesAnrufs = async (optionen) => {
      const kunde = mandanten.naechster();
      const callId = await rufeAn(kunde, optionen);
      const abfrage = await abrufMitFrist(`${srv.localUrl}/api/calls/${callId}`, { headers: kunde.kopf });
      assert.equal(abfrage.status, HTTP_OK);
      const { language, languageExplicit } = await abfrage.json();
      return { language, languageExplicit };
    };
    assert.deepEqual(await spracheDesAnrufs({ language: "de" }), { language: "de", languageExplicit: true }, "Auftrag mit language");
    assert.deepEqual(await spracheDesAnrufs({ to: FR_TARGET }), { language: "en", languageExplicit: false }, "Auftrag ohne language");
  });
});

const PRUEF_CALL_ID = "call_convai_vorbereitung";
const KI_HINWEIS_DE = "ich bin der KI-Assistent von Jonas Beispiel, und ich fasse das Gespräch für Jonas zusammen.";
const ERSTER_SATZ = `Hallo, hier ist Hermes. Es geht um einen Termin – ${KI_HINWEIS_DE}`;
const AN_DRITTE = { calleeIsOwner: false, kiHinweis: KI_HINWEIS_DE };
const AN_EIGENE_NUMMER = { calleeIsOwner: true, kiHinweis: KI_HINWEIS_DE };
const AUF_DEUTSCH = { conversation_config_override: { agent: { language: "de" } } };
const FEHLENDE_EROEFFNUNG = /dynamic_variables\.eroeffnung oder opening_line fehlt/;

const pruefeStart = (inhalt, kontext = AN_DRITTE) => assertEroeffnungGeprueft({ conversation_initiation_client_data: inhalt }, PRUEF_CALL_ID, kontext);

describe("Anrufstart: ohne vollstaendige Eroeffnung mit KI-Satz geht kein Anruf hinaus", () => {
  it("Mit erstem Satz samt KI-Hinweis und Anliegen startet der Anruf an einen Dritten", () => {
    assert.doesNotThrow(() => pruefeStart({ ...AUF_DEUTSCH, dynamic_variables: { eroeffnung: ERSTER_SATZ, opening_line: "Zeile" } }));
  });

  it("An die eigene Nummer genuegt der erste Satz des Agenten, auch ohne Variablen", () => {
    assert.doesNotThrow(() => pruefeStart({ conversation_config_override: { agent: { language: "de", first_message: ERSTER_SATZ } } }, AN_EIGENE_NUMMER));
  });

  for (const { fall, inhalt } of [
    { fall: "der erste Satz leer ist", inhalt: { ...AUF_DEUTSCH, dynamic_variables: { eroeffnung: "", opening_line: "Zeile" } } },
    { fall: "der erste Satz kein Text ist", inhalt: { ...AUF_DEUTSCH, dynamic_variables: { eroeffnung: 5, opening_line: "Zeile" } } },
    { fall: "der erste Satz fehlt", inhalt: { ...AUF_DEUTSCH, dynamic_variables: { opening_line: "Zeile" } } },
    { fall: "der erste Satz keinen KI-Hinweis hat", inhalt: { ...AUF_DEUTSCH, dynamic_variables: { eroeffnung: "Hallo Welt", opening_line: "Zeile" } } },
    { fall: "das Anliegen leer ist", inhalt: { ...AUF_DEUTSCH, dynamic_variables: { eroeffnung: ERSTER_SATZ, opening_line: "" } } },
    { fall: "das Anliegen kein Text ist", inhalt: { ...AUF_DEUTSCH, dynamic_variables: { eroeffnung: ERSTER_SATZ, opening_line: 5 } } },
    { fall: "das Anliegen fehlt", inhalt: { ...AUF_DEUTSCH, dynamic_variables: { eroeffnung: ERSTER_SATZ } } },
    { fall: "alle Variablen fehlen", inhalt: AUF_DEUTSCH },
    { fall: "Variablen und Uebersteuerung fehlen", inhalt: {} },
    { fall: "Variablen fehlen und die Uebersteuerung leer ist", inhalt: { conversation_config_override: {} } },
  ]) {
    it(`Der Anruf an einen Dritten startet nicht, wenn ${fall}`, () => {
      assert.throws(() => pruefeStart(inhalt), FEHLENDE_EROEFFNUNG);
    });
  }

  it("Die Abbruchmeldung nennt die Kennung des Anrufs", () => {
    assert.throws(() => pruefeStart(AUF_DEUTSCH), /Anrufstart abgebrochen \(call=call_convai_vorbereitung\)/);
  });

  for (const agent of [
    { language: "fr", first_message: ERSTER_SATZ },
    { language: "fr", first_message: "" },
    { language: "fr", first_message: 5 },
    { language: "fr" },
    { language: "fr", first_message: "Hallo, falscher Anfang." },
  ]) {
    it(`Ein Dritter in anderer Sprache mit agent ${JSON.stringify(agent)} und ohne Eroeffnungsvariable wird nicht angerufen`, () => {
      assert.throws(() => pruefeStart({ dynamic_variables: {}, conversation_config_override: { agent } }), /Anrufstart abgebrochen/);
    });
  }
});
