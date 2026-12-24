import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { test } from "node:test";

import { assertEroeffnungGeprueft } from "../../src/elevenlabs/eroeffnungs-waechter.ts";
import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import { disclosurePrefixFor } from "../../src/i18n/locales.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { TELNYX_TEST_OWNER_NUMBER, TELNYX_TEST_PEER_NUMBER, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { initInhaltAufPglite } from "./init-inhalt-pglite.js";

const { callLocaleOf } = elevenlabsOutbound();

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;

const OBJECTIVE = "Termin vereinbaren (P4a)";
const FR_TARGET = "+33612345678";

const VORSPANN_ENV = Object.freeze({
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_RESULT_POLL_MS: "150",
});

function seedOwnerDe() {
  return seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }],
  });
}

async function withVorspann(run) {
  const srv = await starteHermesAufPglite({
    env: { ...VORSPANN_ENV },
    seed: seedOwnerDe(),
    ownerNumber: TELNYX_TEST_OWNER_NUMBER,
  });
  try {
    return await run({ srv });
  } finally {
    await srv.stop();
  }
}

const eroeffnungssatzFuer = (language) =>
  language === "fr" ? `Voici l'objet de mon appel : ${OBJECTIVE}.` : `Es geht um Folgendes: ${OBJECTIVE}.`;

function placeCall(srv, { to = TELNYX_TEST_PEER_NUMBER, language } = {}) {
  return abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      to,
      objective: OBJECTIVE,
      opening_sentence: eroeffnungssatzFuer(language),
      ...(language === undefined ? {} : { language }),
    }),
  });
}

async function vorspannInit(srv, optionen) {
  const res = await placeCall(srv, optionen);
  const antwort = await res.text();
  assert.equal(res.status, HTTP_OK, antwort);
  return initInhaltAufPglite(srv, { callId: JSON.parse(antwort).callId });
}

const outboundCall = async (srv) => (await srv.leseSpeicher()).calls.find((call) => call.direction === "outbound");
const wahlen = (srv) => srv.vorspannAttrappe.pfade.filter((pfad) => pfad === "/v2/calls");

describe("P4a-A: der Sprachwunsch ueber die echte HTTP-Route", () => {
  it("P4a-A1: language:'fr' auf ein DE-Ziel -> 200, call.language=fr, agent.language=fr", async () => {
    await withVorspann(async ({ srv }) => {
      const res = await placeCall(srv, { language: "fr" });
      const antwort = await res.text();
      assert.equal(res.status, HTTP_OK, antwort);
      assert.equal(wahlen(srv).length, 1);
      const inhalt = await initInhaltAufPglite(srv, { callId: JSON.parse(antwort).callId });
      assert.equal((await outboundCall(srv)).language, "fr");
      assert.equal(inhalt.conversation_config_override.agent.language, "fr");
    });
  });

  it("P4a-A2: derselbe Anruf spricht die Offenlegung DEUTSCH, nicht franzoesisch (Abnahme 2)", async () => {
    await withVorspann(async ({ srv }) => {
      const inhalt = await vorspannInit(srv, { language: "fr" });
      const eroeffnung = inhalt.dynamic_variables.eroeffnung_gesagt;
      assert.equal(inhalt.conversation_config_override.agent.first_message, "", "nach dem Vorspann ist die erste Nachricht des Agenten leer");
      assert.equal(typeof eroeffnung, "string");
      assert.match(eroeffnung, /assistant IA/, `eroeffnung_gesagt nennt die KI nicht auf franzoesisch: ${JSON.stringify(eroeffnung)}`);
      assert.ok(!eroeffnung.includes("KI-Assistent"), "die Eroeffnung darf kein deutsches Offenlegungs-Fragment tragen");
    });
  });

  it("P4a-A3: 'zz' und 'pt' werden mit 400 unsupported_language abgelehnt - kein Anruf, kein Datensatz", async () => {
    await withVorspann(async ({ srv }) => {
      const vorAnzahl = (await srv.leseSpeicher()).calls.length;
      for (const code of ["zz9", "p"]) {
        const res = await placeCall(srv, { language: code });
        assert.equal(res.status, HTTP_BAD_REQUEST, `code=${code}`);
        const json = await res.json();
        assert.equal(json.code, "invalid_language");
      }
      assert.equal((await srv.leseSpeicher()).calls.length, vorAnzahl);
      assert.equal(wahlen(srv).length, 0);
    });
  });

  it("P4a-A4: 'DE' wird als 'de' akzeptiert (Gross-/Kleinschreibung), 'de-DE' wird abgelehnt (kein Regions-Kuerzen)", async () => {
    await withVorspann(async ({ srv }) => {
      const gross = await placeCall(srv, { language: "DE" });
      assert.equal(gross.status, HTTP_OK, JSON.stringify(await gross.json()));
      assert.equal((await outboundCall(srv)).language, "de");

      const region = await placeCall(srv, { to: FR_TARGET, language: "de_DE" });
      assert.equal(region.status, HTTP_BAD_REQUEST);
      assert.equal((await region.json()).code, "invalid_language");
    });
  });

  it("P4a-A5: ohne language, DE-Ziel -> call.language=en, agent.language=en UND first_message leer, die Eroeffnung steht in eroeffnung_gesagt (I-3/Abnahme 4)", async () => {
    await withVorspann(async ({ srv }) => {
      const inhalt = await vorspannInit(srv);
      assert.equal((await outboundCall(srv)).language, "en", "ein Anruf ohne language wird auf Englisch angelegt");
      assert.equal(inhalt.conversation_config_override.agent.language, "en", "ein Anruf ohne language startet an ElevenLabs auf Englisch");
      assert.equal(inhalt.conversation_config_override.agent.first_message, "", "nach dem Vorspann ist die erste Nachricht des Agenten leer");
      assert.equal(inhalt.dynamic_variables.eroeffnung, "", "nach dem Vorspann traegt die Eroeffnungsvariable keinen Satz");
    });
  });

  it("P4a-A6: ohne language, FR-Ziel -> Gespraech ENGLISCH, Offenlegung ENGLISCH (eine Sprache je Anruf)", async () => {
    await withVorspann(async ({ srv }) => {
      const inhalt = await vorspannInit(srv, { to: FR_TARGET });
      assert.equal(inhalt.conversation_config_override.agent.language, "en", "ohne language gilt der Rueckfall Englisch, nicht das Land des Angerufenen");
      assert.equal(inhalt.conversation_config_override.agent.first_message, "", "nach dem Vorspann ist die erste Nachricht des Agenten leer");
      const eroeffnung = inhalt.dynamic_variables.eroeffnung_gesagt;
      assert.match(eroeffnung, /AI assistant/, `eroeffnung_gesagt traegt nicht den englischen Pflichtsatz: ${JSON.stringify(eroeffnung)}`);
      assert.ok(!eroeffnung.includes("KI-Assistent"), "die Eroeffnung darf kein deutsches Offenlegungs-Fragment tragen");
    });
  });
});

describe("Anrufabfrage: gewaehlte Sprache und Rueckfall sind unterscheidbar", () => {
  it("GET /api/calls/:id meldet languageExplicit nur, wenn der Auftrag eine Sprache nannte", async () => {
    await withVorspann(async ({ srv }) => {
      const spracheDesAnrufs = async (optionen) => {
        const res = await placeCall(srv, optionen);
        const antwort = await res.text();
        assert.equal(res.status, HTTP_OK, antwort);
        const abfrage = await abrufMitFrist(`${srv.localUrl}/api/calls/${JSON.parse(antwort).callId}`);
        assert.equal(abfrage.status, HTTP_OK);
        const { language, languageExplicit } = await abfrage.json();
        return { language, languageExplicit };
      };
      assert.deepEqual(await spracheDesAnrufs({ language: "de" }), { language: "de", languageExplicit: true }, "Auftrag mit language");
      assert.deepEqual(await spracheDesAnrufs({ to: FR_TARGET }), { language: "en", languageExplicit: false }, "Auftrag ohne language");
    });
  });
});

const DE_NUMMER = TELNYX_TEST_PEER_NUMBER;

describe("P4a-B: der Sprachwunsch des Anrufs bestimmt Sprache und Stimme", () => {
  it("P4a-B1: language='fr', Ziel DE -> language=fr, Stimme ist die eine", () => {
    const ergebnis = callLocaleOf({ call: { to: DE_NUMMER, language: "fr" } });
    assert.equal(ergebnis.language, "fr");
    assert.equal(ergebnis.voiceId, "cqPdIo76zSHFDcSZpFov");
  });

  it("P4a-B2: ohne language, Ziel DE -> language=en", () => {
    const ergebnis = callLocaleOf({ call: { to: DE_NUMMER } });
    assert.equal(ergebnis.language, "en", "ohne language spricht der Anruf Englisch");
  });

  it("P4a-B3: Positiv-Kontrolle - zwei Anrufe haben unterscheidbare Sprachen", () => {
    const fall1 = callLocaleOf({ call: { to: DE_NUMMER, language: "fr" } });
    const fall2 = callLocaleOf({ call: { to: FR_TARGET } });

    assert.notEqual(fall1.language, fall2.language);
  });
});

const WAECHTER_CALL_ID = "call_p4a_waechter";

const KI_HINWEIS_DE = "ich bin der KI-Assistent von Jonas Beispiel, und ich fasse das Gespräch für Jonas zusammen.";

async function pruefeStart({ body, callId, calleeIsOwner = false, kiHinweis = KI_HINWEIS_DE }) {
  assertEroeffnungGeprueft(body, callId, { calleeIsOwner, kiHinweis });
}

function koerperMit(agentUeberschreibung) {
  return {
    agent_id: "agent_x",
    agent_phone_number_id: "phnum_x",
    to_number: "+491737250000",
    conversation_initiation_client_data: {
      dynamic_variables: {},
      conversation_config_override: { agent: agentUeberschreibung },
    },
  };
}

describe("P4a-C: agent.first_message gibt es nur beim Besitzer, in keiner Sprache bei Dritten", () => {
  it("P4a-C1: Dritter in anderer Sprache OHNE first_message und ohne Eroeffnung -> Wurf", async () => {
    await assert.rejects(() =>
      pruefeStart({
        body: koerperMit({ language: "fr" }),
        callId: WAECHTER_CALL_ID,
      }),
    );
  });

  it("P4a-C2: Dritter in anderer Sprache MIT first_message, die mit einem Offenlegungssatz beginnt -> Wurf", async () => {
    const eroeffnung = `${disclosurePrefixFor("de")} Pin Testowner ruft im Auftrag an.`;
    await assert.rejects(() =>
      pruefeStart({
        body: koerperMit({ language: "fr", first_message: eroeffnung }),
        callId: WAECHTER_CALL_ID,
      }),
      /Anrufstart abgebrochen/,
    );
  });

  it("P4a-C4: calleeIsOwner=true + andere Sprache + Owner-Begruessung (ohne Pflichtsatz) -> kein Wurf (OC-P2 unveraendert, I-2)", async () => {
    await assert.doesNotReject(() =>
      pruefeStart({
        body: koerperMit({ language: "fr", first_message: "Hallo Pin, hier ist dein KI-Assistent." }),
        callId: WAECHTER_CALL_ID,
        calleeIsOwner: true,
      }),
    );
  });
});


const KI_ERSTSATZ =
  "Hallo, hier ist Hermes. Es geht um einen Termin – ich bin der KI-Assistent von Jonas Beispiel, und ich fasse das Gespräch für Jonas zusammen.";
const GATE_MELDUNG = /dynamic_variables\.eroeffnung oder opening_line fehlt oder traegt nicht den KI-Satz vor der ersten Frage/;

function gateStart(inhalt, extra = {}) {
  const body = { conversation_initiation_client_data: inhalt };
  return { lauf: pruefeStart({ body, callId: "c2", ...extra }) };
}

describe("Eroeffnung-Gate: Abbruchmeldung und Randfaelle", () => {
  it("ohne dynamic_variables bricht der Anrufstart mit der Gate-Meldung ab, nicht mit einem Programmfehler", async () => {
    const { lauf } = gateStart({ conversation_config_override: { agent: { language: "de" } } });
    await assert.rejects(lauf, GATE_MELDUNG);
  });

  it("eine fehlende Eroeffnung nennt die Gate-Meldung mit der Anruf-Kennung", async () => {
    const { lauf } = gateStart({ dynamic_variables: { opening_line: "es geht um einen Termin." }, conversation_config_override: { agent: { language: "de" } } });
    await assert.rejects(lauf, /Anrufstart abgebrochen \(call=c2\): dynamic_variables\.eroeffnung/);
  });

  it("opening_line allein genuegt nicht, die Eroeffnung allein auch nicht", async () => {
    for (const variablen of [{ eroeffnung: KI_ERSTSATZ }, { opening_line: "es geht um einen Termin." }]) {
      const { lauf } = gateStart({ dynamic_variables: variablen, conversation_config_override: { agent: { language: "de" } } });
      await assert.rejects(lauf, GATE_MELDUNG);
    }
  });
});

const GATE_MELDUNG_C3 = /Anrufstart abgebrochen \(call=c3\): dynamic_variables\.eroeffnung oder opening_line fehlt/;
const KI_ERSTSATZ_C3 = "Hallo, hier ist Hermes. Es geht um einen Termin – ich bin der KI-Assistent von Jonas Beispiel, und ich fasse das Gespräch für Jonas zusammen.";

function gateStartOhneDaten(body, extra = {}) {
  return { lauf: pruefeStart({ body, callId: "c3", ...extra }) };
}

describe("Eroeffnung-Gate: Grenzen des Koerpers", () => {
  it("Eroeffnung-Gate: ohne uebergebene Variablen bricht der Anruf mit der Gate-Meldung ab", async () => {
    const { lauf } = gateStartOhneDaten({
      conversation_initiation_client_data: { conversation_config_override: { agent: { language: "de" } } },
    });
    await assert.rejects(lauf, GATE_MELDUNG_C3);
  });

  it("Eroeffnung-Gate: mit Variablen und gleicher Sprache geht der Anruf raus", async () => {
    const { lauf } = gateStartOhneDaten({
      conversation_initiation_client_data: {
        dynamic_variables: { eroeffnung: KI_ERSTSATZ_C3, opening_line: "es geht um einen Termin." },
        conversation_config_override: { agent: { language: "de" } },
      },
    });
    await assert.doesNotReject(lauf);
  });

  it("Eroeffnung-Gate: ohne Angabe zum Besitzer gilt der Angerufene als Dritter, auch in anderer Sprache", async () => {
    const { lauf } = gateStartOhneDaten(
      { conversation_initiation_client_data: { conversation_config_override: { agent: { language: "fr", first_message: "Bonjour." } } } },
      { calleeIsOwner: undefined },
    );
    await assert.rejects(lauf, /Anrufstart abgebrochen/);
  });
});

describe("Eroeffnung-Gate: KI-Hinweis in der Eroeffnung", () => {
  const faelle = [
    ["ohne KI-Hinweis", "Hallo, es geht um einen Termin."],
    ["KI-Hinweis erst nach einer Frage", "Hallo, passt es gerade? Ich rufe an, ich bin der KI-Assistent von Jonas Beispiel, und ich fasse das Gespräch für Jonas zusammen."],
  ];
  for (const [name, eroeffnung] of faelle) {
    it(`bricht ab: ${name}, auch mit gesetztem opening_line, ohne Netzaufruf`, async () => {
      const { lauf } = gateStart({
        dynamic_variables: { eroeffnung, opening_line: "es geht um einen Termin." },
        conversation_config_override: { agent: { language: "de" } },
      });
      await assert.rejects(lauf, GATE_MELDUNG);
    });
  }
});

describe("Nullish-Vorbereitung: Offenlegungs- und Gespraechssprache", () => {
  const FAELLE = [
    { name: "Angerufener in Deutschland faellt auf Englisch", to: "+4915123456789", erwartet: "en" },
    { name: "Angerufener in Frankreich faellt auf Englisch", to: FR_TARGET, erwartet: "en" },
    { name: "Angerufener in Grossbritannien faellt auf Englisch", to: "+447911123456", erwartet: "en" },
    { name: "Land ohne Sprachtabelle faellt auf Englisch", to: "+819012345678", erwartet: "en" },
    { name: "+1 faellt auf Englisch", to: "+15125550143", erwartet: "en" },
    { name: "keine Nummer faellt auf Englisch", to: null, erwartet: "en" },
    { name: "unbrauchbare Nummer faellt auf Englisch", to: "keine", erwartet: "en" },
  ];

  it("Anrufsprache ohne angegebene Sprache: unabhaengig vom Angerufenen Englisch", () => {
    for (const fall of FAELLE)
      assert.equal(callLocaleOf({ call: { to: fall.to } }).language, fall.erwartet, fall.name);
  });

  it("Gespraechssprache: angegebene Sprache vor Rueckfall Englisch, leere Angabe zaehlt als fehlend", () => {
    assert.equal(callLocaleOf({ call: { to: null, language: "fr" } }).language, "fr");
    assert.equal(callLocaleOf({ call: { to: null, language: "" } }).language, "en", "leere Sprachangabe faellt auf Englisch");
    assert.equal(callLocaleOf({ call: { to: null } }).language, "en", "fehlende Sprachangabe faellt auf Englisch");
  });
});

const PRUEF_CALL_ID = "call_convai_vorbereitung";
const PRUEF_ERSTSATZ = "Hallo, hier ist Hermes. Es geht um einen Termin – ich bin der KI-Assistent von Jonas Beispiel, und ich fasse das Gespräch für Jonas zusammen.";
const FEHLENDE_ERROEFFNUNG = /dynamic_variables\.eroeffnung oder opening_line fehlt/;
const KONTEXT_DE = { calleeIsOwner: false, kiHinweis: KI_HINWEIS_DE };

function koerperMitVariablen(variablen, agent = { language: "de" }) {
  return {
    conversation_initiation_client_data: {
      ...(variablen === undefined ? {} : { dynamic_variables: variablen }),
      conversation_config_override: { agent },
    },
  };
}

const VARIABLEN_TABELLE = [
  [{ eroeffnung: PRUEF_ERSTSATZ, opening_line: "Zeile" }, undefined],
  [{ eroeffnung: "", opening_line: "Zeile" }, FEHLENDE_ERROEFFNUNG],
  [{ eroeffnung: 5, opening_line: "Zeile" }, FEHLENDE_ERROEFFNUNG],
  [{ opening_line: "Zeile" }, FEHLENDE_ERROEFFNUNG],
  [{ eroeffnung: PRUEF_ERSTSATZ, opening_line: "" }, FEHLENDE_ERROEFFNUNG],
  [{ eroeffnung: PRUEF_ERSTSATZ, opening_line: 5 }, FEHLENDE_ERROEFFNUNG],
  [{ eroeffnung: PRUEF_ERSTSATZ }, FEHLENDE_ERROEFFNUNG],
  [{ eroeffnung: "Hallo Welt", opening_line: "Zeile" }, FEHLENDE_ERROEFFNUNG],
  [undefined, FEHLENDE_ERROEFFNUNG],
];

for (const [variablen, erwartet] of VARIABLEN_TABELLE) {
  test(`convai: Eroeffnungspruefung mit dynamic_variables ${JSON.stringify(variablen)} ${erwartet ? "wirft" : "geht durch"}`, () => {
    const aufruf = () => assertEroeffnungGeprueft(koerperMitVariablen(variablen), PRUEF_CALL_ID, KONTEXT_DE);
    if (erwartet) assert.throws(aufruf, erwartet);
    else assert.doesNotThrow(aufruf);
  });
}

test("convai: eine eigene agent.first_message ersetzt die Eroeffnungsvariable, auch ohne dynamic_variables", () => {
  const body = koerperMitVariablen(undefined, { language: "de", first_message: PRUEF_ERSTSATZ });
  assert.doesNotThrow(() => assertEroeffnungGeprueft(body, PRUEF_CALL_ID, { calleeIsOwner: true, kiHinweis: KI_HINWEIS_DE }));
});

test("convai: ohne Override und ohne Variablen bricht der Anrufstart mit der Gate-Meldung ab", () => {
  assert.throws(() => assertEroeffnungGeprueft({ conversation_initiation_client_data: {} }, PRUEF_CALL_ID, KONTEXT_DE), FEHLENDE_ERROEFFNUNG);
});

test("convai: ein leeres Override ohne Variablen bricht mit der Gate-Meldung ab", () => {
  const body = { conversation_initiation_client_data: { conversation_config_override: {} } };
  assert.throws(() => assertEroeffnungGeprueft(body, PRUEF_CALL_ID, KONTEXT_DE), FEHLENDE_ERROEFFNUNG);
});

const ANDERE_SPRACHE_TABELLE = [
  { language: "fr", first_message: PRUEF_ERSTSATZ },
  { language: "fr", first_message: "" },
  { language: "fr", first_message: 5 },
  { language: "fr" },
  { language: "fr", first_message: "Hallo, falscher Anfang." },
];

for (const agent of ANDERE_SPRACHE_TABELLE) {
  test(`convai: ein Dritter in anderer Sprache mit agent ${JSON.stringify(agent)} und ohne Eroeffnungsvariable startet nicht`, () => {
    assert.throws(() => assertEroeffnungGeprueft(koerperMitVariablen({}, agent), PRUEF_CALL_ID, KONTEXT_DE), /Anrufstart abgebrochen/);
  });
}
