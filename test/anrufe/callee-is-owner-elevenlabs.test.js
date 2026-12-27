import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  pinCall,
  pinStore,
  sendeAnrufstartKoerper,
} from "../helpers/elevenlabs-anrufstart-attrappe.mjs";
import { SPOKEN_TRANSLITERATION_STEMS } from "../umlaut-stems-helper.js";
import { begruessungszeile } from "../helpers.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { AGENT_DATEIEN, agentKonfig, ladeAgentDatei, rendern } from "../helpers/el-vorlage-variablen.mjs";

process.env.CONSULT_ENABLED = "true";
process.env.ASSISTANT_CONTEXT_ENABLED = "true";
const { elevenlabsOutbound } = await import("../../src/elevenlabs/registry.ts");
const { makeElevenLabsOutbound, makeVorspannErzeuger } = elevenlabsOutbound();
const { consultAllowedForCall } = await import("../../src/consult/gate.ts");
const { LOCALES } = await import("../../src/i18n/locales.ts");
const { OVERRIDE_ALLOWED_LEAF_PATHS, assertEroeffnungGeprueft } =
  await import("../../src/elevenlabs/eroeffnungs-waechter.ts");

const OWNER_NAME = "Pin Testowner";
const FIRST_NAME = "Pin";
const GOLDEN_PATH = "test/fixtures/el-anrufstart-fremdziel.json";

const LAUFABHAENGIG = "<LAUFABHAENGIG>";
const LAUFABHAENGIGE_VARIABLEN = ["today", "consult_available"];

const ZIEL_JE_SPRACHE = Object.freeze({
  de: "+491737250000",
  fr: "+33612345678",
  en: "+447700900123",
});

const KI_WORT = Object.freeze({ de: /\bKI\b/, fr: /\bIA\b/, en: /\bAI\b/ });

const OFFENLEGUNGSSATZ = Object.freeze({
  de: "Guten Tag, hier spricht ein KI-Assistent im Auftrag von Pin Testowner. Das Gespräch wird für meinen Auftraggeber zusammengefasst.",
  fr: "Bonjour, ceci est un assistant IA mandaté par Pin Testowner. Cette conversation sera résumée pour mon mandant.",
  en: "Hello, this is an AI assistant calling on behalf of Pin Testowner. This conversation will be summarised for the person I represent.",
});

const OFFENLEGUNGS_FRAGMENTE = Object.freeze({
  de: ["im Auftrag von", "zusammengefasst"],
  fr: ["mandaté par", "résumée"],
  en: ["on behalf of", "summarised"],
});


function ownerStore(tenantContext) {
  return pinStore({ profil: { allowConsult: true }, tenantContext });
}

async function koerperFuer({ call, store = pinStore({ profil: { allowConsult: true } }) }) {
  return sendeAnrufstartKoerper({ makeElevenLabsOutbound, consultAllowedForCall, store, call });
}

const rumpfVon = (koerper) => koerper.conversation_initiation_client_data;
const variablenVon = (koerper) => rumpfVon(koerper).dynamic_variables;
const uebersteuerungVon = (koerper) => rumpfVon(koerper).conversation_config_override;

function mitZeile(call) {
  return { ...call, ...begruessungszeile(satzAusAuftrag(call.goal, call.language)) };
}

function fremdZiel(sprache = "de") {
  return mitZeile({ ...pinCall(), to: ZIEL_JE_SPRACHE[sprache], language: sprache });
}

function ownerZiel(sprache = "de", calleeIsOwner = true) {
  return mitZeile({ ...pinCall(), to: ZIEL_JE_SPRACHE[sprache], language: sprache, calleeIsOwner });
}

describe("OC-P2-A: ein Fremd-Ziel sieht exakt den Bestands-Anfragekoerper", () => {
  it("OC-P2-A1: Fremd-Ziel - der Koerper traegt keinen Blatt-Pfad agent.first_message", async () => {
    const koerper = await koerperFuer({ call: fremdZiel() });

    assert.ok(
      !JSON.stringify(koerper).includes("first_message"),
      "der Anfragekoerper eines Fremd-Ziels darf das Wort first_message nirgends fuehren - der Offenlegungssatz bleibt statischer Anbieter-Text",
    );
    assert.deepEqual(Object.keys(uebersteuerungVon(koerper).agent), ["language"]);
  });

  it("OC-P2-A2: Fremd-Ziel - callee_relation ist der leere String", async () => {
    const koerper = await koerperFuer({ call: fremdZiel() });

    assert.equal(variablenVon(koerper).callee_relation, "");
  });

  it("OC-P2-A3: Fremd-Ziel - der Rest des Koerpers ist byte-identisch zum Bestand (Golden aus master)", async () => {
    const koerper = await koerperFuer({ call: fremdZiel() });
    const variablen = variablenVon(koerper);

    assert.equal(variablen.callee_relation, "", "Voraussetzung dieses Vergleichs (s. A2)");
    delete variablen.callee_relation;
    for (const name of LAUFABHAENGIGE_VARIABLEN) variablen[name] = LAUFABHAENGIG;

    const golden = JSON.parse(readFileSync(GOLDEN_PATH, "utf8"));
    assert.deepEqual(rumpfVon(koerper), golden.conversation_initiation_client_data);
  });

  it("OC-P2-A4: Fremd-Ziel - das Uebersteuerungs-Objekt fuehrt nur Sprache und Stimme", async () => {
    const koerper = await koerperFuer({ call: fremdZiel() });
    const uebersteuerung = uebersteuerungVon(koerper);

    assert.deepEqual(Object.keys(uebersteuerung), ["agent", "tts"]);
    assert.deepEqual(Object.keys(uebersteuerung.agent), ["language"]);
    assert.deepEqual(Object.keys(uebersteuerung.tts), ["voice_id"]);
  });
});

describe("OC-P2-B: das Owner-Ziel bekommt die KI-Eroeffnung und die Prompt-Sektion", () => {
  for (const sprache of Object.keys(ZIEL_JE_SPRACHE)) {
    const bundle = () => LOCALES[sprache];

    it(`OC-P2-B1-${sprache}: die uebersteuerte first_message beginnt mit der Owner-Begruessung`, async () => {
      const koerper = await koerperFuer({ call: ownerZiel(sprache) });
      const wert = uebersteuerungVon(koerper).agent.first_message;

      assert.equal(typeof wert, "string");
      assert.ok(
        wert.startsWith(bundle().ownerOpening(FIRST_NAME)),
        `first_message beginnt nicht mit der Owner-Begruessung: ${JSON.stringify(wert)}`,
      );
    });

    it(`OC-P2-B2-${sprache}: die Eroeffnung traegt den Offenlegungssatz NICHT, auch nicht als Fragment`, async () => {
      const koerper = await koerperFuer({ call: ownerZiel(sprache) });
      const wert = uebersteuerungVon(koerper).agent.first_message;

      assert.ok(!wert.includes(bundle().disclosure(OWNER_NAME)));
      for (const fragment of OFFENLEGUNGS_FRAGMENTE[sprache]) {
        assert.ok(!wert.includes(fragment), `Offenlegungs-Fragment in der Eroeffnung: ${fragment}`);
      }
    });

    it(`OC-P2-B3-${sprache}: die Eroeffnung traegt keinen unaufgeloesten Platzhalter`, async () => {
      const koerper = await koerperFuer({ call: ownerZiel(sprache) });

      assert.ok(!uebersteuerungVon(koerper).agent.first_message.includes("{{"));
    });

    it(`OC-P2-B4-${sprache}: die Eroeffnung nennt die Maschine beim Namen (KI/IA/AI)`, async () => {
      const koerper = await koerperFuer({ call: ownerZiel(sprache) });
      const wert = uebersteuerungVon(koerper).agent.first_message;

      assert.match(wert, KI_WORT[sprache]);
    });

    it(`OC-P2-B5-${sprache}: callee_relation nennt den Auftraggeber und traegt keinen Platzhalter`, async () => {
      const variablen = variablenVon(await koerperFuer({ call: ownerZiel(sprache) }));

      assert.ok(variablen.callee_relation.includes(OWNER_NAME));
      assert.ok(!variablen.callee_relation.includes("{{"));
    });

    it(`OC-P2-B6-${sprache}: callee_relation traegt den VOLLSTAENDIGEN Offenlegungssatz als Rueckfall`, async () => {
      const variablen = variablenVon(await koerperFuer({ call: ownerZiel(sprache) }));

      assert.ok(
        variablen.callee_relation.includes(bundle().disclosure(OWNER_NAME)),
        "ohne den vollen Satz ist die Pflicht-Rueckfallzeile nicht gebaut (Spec 2.2 / Invariante 4c)",
      );
    });

    it(`Anruf an die eigene Nummer (${sprache}): Nimmt jemand anderes ab, kennt der Agent aus situation den vollen Offenlegungssatz in der Anrufsprache`, async () => {
      const { situation } = variablenVon(await koerperFuer({ call: ownerZiel(sprache) }));

      assert.equal(
        situation,
        `You called Pin Testowner's own number, so you are speaking with Pin Testowner. Talk to them directly, by first name and informally, and ask them what only they can know. If someone else is on the line, first say word for word: "${OFFENLEGUNGSSATZ[sprache]}" Then carry on as in a normal call on behalf of Pin Testowner.`,
      );
    });
  }

  it("OC-P2-B7: opening_line reist im Owner-Fall weiterhin mit", async () => {
    const variablen = variablenVon(await koerperFuer({ call: ownerZiel("de") }));

    assert.ok(variablen.opening_line.length > 0);
  });
});

describe("OC-P2-C: jede unvollstaendige Lage faellt auf den Offenlegungs-Rahmen zurueck", () => {
  const ohneUebersteuerung = (koerper) => {
    assert.ok(!JSON.stringify(koerper).includes("first_message"));
    assert.deepEqual(Object.keys(uebersteuerungVon(koerper).agent), ["language"]);
  };

  it("OC-P2-C1: calleeIsOwner fehlt (Bestands-Datensatz) -> keine Uebersteuerung, callee_relation leer", async () => {
    const koerper = await koerperFuer({ call: mitZeile({ ...pinCall(), to: ZIEL_JE_SPRACHE.de }) });

    ohneUebersteuerung(koerper);
    assert.equal(variablenVon(koerper).callee_relation, "");
  });

  it("OC-P2-C2: calleeIsOwner === false -> keine Uebersteuerung, callee_relation leer", async () => {
    const koerper = await koerperFuer({ call: ownerZiel("de", false) });

    ohneUebersteuerung(koerper);
    assert.equal(variablenVon(koerper).callee_relation, "");
  });

  it('OC-P2-C3: calleeIsOwner === "true" (String) -> keine Uebersteuerung, callee_relation leer', async () => {
    const koerper = await koerperFuer({ call: ownerZiel("de", "true") });

    ohneUebersteuerung(koerper);
    assert.equal(variablenVon(koerper).callee_relation, "");
  });

  it("OC-P2-C4: Owner-Ziel ohne Vornamen -> keine Uebersteuerung (es gibt keinen Namens-Rueckfall)", async () => {
    const koerper = await koerperFuer({
      call: ownerZiel("de"),
      store: ownerStore(() => ({ ownerName: OWNER_NAME, firstName: "  " })),
    });

    ohneUebersteuerung(koerper);
    assert.ok(variablenVon(koerper).callee_relation.includes(OWNER_NAME));
  });

  it("OC-P2-C5: ein Vorname mit {{ -> keine Uebersteuerung (der einzige erreichbare Platzhalter-Weg)", async () => {
    const koerper = await koerperFuer({
      call: ownerZiel("de"),
      store: ownerStore(() => ({ ownerName: OWNER_NAME, firstName: "{{owner_name}}" })),
    });

    ohneUebersteuerung(koerper);
    assert.ok(variablenVon(koerper).callee_relation.includes(OWNER_NAME));
  });
});

const WAECHTER_CALL_ID = "call-pin-waechter";

const koerperMitUebersteuerung = (override) => ({
  agent_id: "pin-agent",
  to_number: "+491737250000",
  conversation_initiation_client_data: { conversation_config_override: override },
});

const MIT_EROEFFNUNG = () =>
  koerperMitUebersteuerung({ agent: { language: "de", first_message: "Hallo Pin." } });

describe("OC-P2-D: agent.first_message ist ohne Owner-Kontext ein Abbruch, kein stiller Filter", () => {
  it("OC-P2-D1: calleeIsOwner weggelassen -> Wurf", () => {
    assert.throws(
      () => assertEroeffnungGeprueft(MIT_EROEFFNUNG(), WAECHTER_CALL_ID, {}),
      /agent\.first_message/,
    );
  });

  it("OC-P2-D2: calleeIsOwner === false -> Wurf", () => {
    assert.throws(
      () => assertEroeffnungGeprueft(MIT_EROEFFNUNG(), WAECHTER_CALL_ID, { calleeIsOwner: false }),
      /agent\.first_message/,
    );
  });

  it("OC-P2-D3: calleeIsOwner === true -> kein Wurf (Positiv-Kontrolle)", () => {
    assert.doesNotThrow(() => assertEroeffnungGeprueft(MIT_EROEFFNUNG(), WAECHTER_CALL_ID, { calleeIsOwner: true }));
  });

  it("OC-P2-D4: ein VIERTER Pfad bricht auch im Owner-Kontext ab", () => {
    const body = koerperMitUebersteuerung({ agent: { language: "de" }, tts: { speed: 1.2 } });

    assert.throws(
      () => assertEroeffnungGeprueft(body, WAECHTER_CALL_ID, { calleeIsOwner: true }),
      /tts\.speed/,
    );
    assert.ok(!OVERRIDE_ALLOWED_LEAF_PATHS.includes("tts.speed"));
  });
});

describe("OC-P2-E: den eigenen Auftraggeber fragt der Agent nicht, waehrend er mit ihm spricht", () => {
  const mitOffenemProfil = (call) =>
    koerperFuer({ call, store: pinStore({ profil: { allowConsult: true } }) });

  it("OC-P2-E1: Owner-Anruf -> consult_available ist available, wenn das Profil es erlaubt (#4395)", async () => {
    const variablen = variablenVon(await mitOffenemProfil(ownerZiel("de")));

    assert.equal(variablen.consult_available, "available");
  });

  it("OC-P2-E3: Owner-Anruf -> callee_relation weist auf get_consult und nennt kein Rueckfrage-Verbot (#4395)", async () => {
    const beziehung = variablenVon(await mitOffenemProfil(ownerZiel("de"))).callee_relation;

    assert.ok(beziehung.includes("call get_consult and put the question to their assistant"));
    assert.ok(beziehung.includes("There is no message to pass on: if something is unclear, ask them directly."));
    assert.ok(!beziehung.includes("nobody else to consult"));
  });

  it("OC-P2-E4: Owner-Anruf ohne allowConsult -> weiterhin unavailable", async () => {
    const koerper = await koerperFuer({
      call: ownerZiel("de"),
      store: pinStore({ profil: { allowConsult: false } }),
    });

    assert.equal(variablenVon(koerper).consult_available, "unavailable");
  });

  it("OC-P2-E2: Fremd-Anruf mit identischem Aufbau -> unveraendert available (Gegenprobe)", async () => {
    const variablen = variablenVon(await mitOffenemProfil(fremdZiel()));

    assert.equal(
      variablen.consult_available,
      "available",
      "ohne diese Gegenprobe belegt E1 nur, dass irgendetwas unavailable ist",
    );
  });
});

const erlaubnisKarte = (datei) => ladeAgentDatei(datei).platform_settings.overrides.conversation_config_override;

describe("OC-P2-F: jede Agent-Datei traegt die Erlaubnis und den Platzhalter an der richtigen Stelle", () => {
  for (const datei of AGENT_DATEIEN) {
  it(`OC-P2-F1 ${datei}: die Erlaubnis-Karte fuehrt agent.first_message === true`, () => {
    const karte = erlaubnisKarte(datei);

    assert.equal(karte.agent.first_message, true);
  });

  it(`OC-P2-F2 ${datei}: die Erlaubnis-Karte enthaelt keinen _-Doku-Schluessel (der reiste beim Push mit)`, () => {
    const karte = erlaubnisKarte(datei);

    assert.ok(
      !JSON.stringify(karte).includes('"_'),
      'der Push ERSETZT Dict-Felder - ein "_"-Schluessel in dieser Karte ginge an den Anbieter',
    );
  });

  }

  it("OC-P2-F3 produktion.json: {{callee_relation}} steht im Prompt", () => {
    const { agent } = ladeAgentDatei("produktion.json").conversation_config;

    assert.ok(
      agent.prompt.prompt.includes("{{callee_relation}}"),
      "der Platzhalter fehlt im Prompt der Vorlage",
    );
  });

  it("staging.json: Nimmt an der eigenen Nummer des Auftraggebers jemand anderes ab, liest der Agent den vollen Offenlegungssatz", async () => {
    const variablen = variablenVon(await koerperFuer({ call: ownerZiel("de") }));
    const gelesen = rendern(agentKonfig("staging.json").agent.prompt.prompt, variablen);

    assert.ok(gelesen.includes(OFFENLEGUNGSSATZ.de), `"${OFFENLEGUNGSSATZ.de}" erreicht den Agenten nicht. Er liest: ${gelesen}`);
  });
});

describe("OC-P2-G: die neuen gesprochenen Strings tragen keine Transliteration", () => {
  it("OC-P2-G1: LOCALES.de.ownerOpening traegt keine ASCII-Ersatzschreibung", () => {
    assert.doesNotMatch(LOCALES.de.ownerOpening(FIRST_NAME), SPOKEN_TRANSLITERATION_STEMS);
  });

  it("OC-P2-G2: LOCALES.fr.ownerOpening traegt keine ASCII-Ersatzschreibung", () => {
    assert.doesNotMatch(LOCALES.fr.ownerOpening(FIRST_NAME), SPOKEN_TRANSLITERATION_STEMS);
  });
});

const { erzeugeTexte } = await import("../../src/anrufe/eingang.ts");

const AUFTRAG_3488 = Object.freeze({
  de: "Ich möchte einen Termin zur Bremsenprüfung vereinbaren",
  en: "I would like to arrange a brake inspection appointment",
  fr: "Je voudrais prendre rendez-vous pour un contrôle des freins",
});
const ERWARTET_3488 = Object.freeze({
  de: `Hallo, hier ist Hermes. Ich möchte einen Termin zur Bremsenprüfung vereinbaren – ich bin der KI-Assistent von ${OWNER_NAME}, und ich fasse das Gespräch für ${FIRST_NAME} zusammen.`,
  en: `Hello, this is Hermes. I would like to arrange a brake inspection appointment – I am the AI assistant of ${OWNER_NAME}, and I will summarise this conversation for ${FIRST_NAME}.`,
  fr: `Bonjour, ici Hermes. Je voudrais prendre rendez-vous pour un contrôle des freins – je suis l'assistant IA de ${OWNER_NAME}, et je résume cette conversation pour ${FIRST_NAME}.`,
});
const KI_HINWEIS_3488 = Object.freeze({
  de: `ich bin der KI-Assistent von ${OWNER_NAME}`,
  en: `I am the AI assistant of ${OWNER_NAME}`,
  fr: `je suis l'assistant IA de ${OWNER_NAME}`,
});
const ZUSAMMENFASSUNG_3488 = Object.freeze({
  de: `, und ich fasse das Gespräch für ${FIRST_NAME} zusammen.`,
  en: `, and I will summarise this conversation for ${FIRST_NAME}.`,
  fr: `, et je résume cette conversation pour ${FIRST_NAME}.`,
});
const PLATZHALTER_3488 = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;

const anrufIn3488 = (sprache, felder = {}) =>
  mitZeile({
    ...pinCall(),
    to: ZIEL_JE_SPRACHE[sprache],
    language: sprache,
    goal: AUFTRAG_3488[sprache],
    ...felder,
  });
const namensStore3488 = (ownerName) => pinStore({ tenantContext: () => ({ ownerName, firstName: FIRST_NAME }) });
const TON_BYTES_JE_ZEICHEN = 1000;

async function vorspann3488(call, store = pinStore()) {
  const gesprochen = [];
  const synthese = async (text) => {
    gesprochen.push(text);
    const bytes = new Uint8Array(text.length * TON_BYTES_JE_ZEICHEN);
    return { ok: true, wert: { audio: Promise.resolve({ complete: true, bytes }), contentType: "audio/mpeg" } };
  };
  const vorspann = await makeVorspannErzeuger({ store, texte: erzeugeTexte(), synthese })(call);
  assert.equal(vorspann.rueckfall, undefined, "der Vorspann wird gesprochen, kein Rueckfall");
  assert.deepEqual(gesprochen, [vorspann.text], "die Sprachausgabe bekommt genau den Text des Vorspanns");
  return vorspann.text;
}
const zaehle3488 = (text, teil) => text.split(teil).length - 1;

function karteGesprochen3488(koerper, sprache, datei) {
  const konfig = ladeAgentDatei(datei).conversation_config;
  const preset = konfig.language_presets[sprache];
  const satz = sprache === "en" ? konfig.agent.first_message : preset.overrides.agent.first_message;
  const variablen = variablenVon(koerper);
  return satz.replace(PLATZHALTER_3488, (_treffer, name) => String(variablen[name] ?? ""));
}

describe("3488-H2: Anlass vor KI-Satz im selben ersten Redebeitrag", () => {
  it("E1 E3 G5: die Karte spricht Gruss, Anlass, KI-Satz, Zusammenfassung - de, en, fr", async () => {
    for (const sprache of Object.keys(ZIEL_JE_SPRACHE)) {
      const koerper = await koerperFuer({ call: anrufIn3488(sprache) });
      for (const datei of AGENT_DATEIEN) {
        const gesprochen = karteGesprochen3488(koerper, sprache, datei);
        const fall = `${datei} Sprache ${sprache}`;
        assert.equal(gesprochen, ERWARTET_3488[sprache], fall);
        assert.equal(zaehle3488(gesprochen, KI_HINWEIS_3488[sprache]), 1, `${fall}: KI-Satz genau einmal`);
        assert.ok(!gesprochen.includes("?") && !/[[\]]/.test(gesprochen), `${fall}: keine Frage, keine Klammern`);
      }
      assert.equal(uebersteuerungVon(koerper).agent.first_message, undefined);
    }
  });

  it("E1 E9: der Vorspann spricht denselben Text und endet mit dem ganzen KI-Satz", async () => {
    for (const sprache of Object.keys(ZIEL_JE_SPRACHE)) {
      const text = await vorspann3488(anrufIn3488(sprache));
      assert.equal(text, ERWARTET_3488[sprache], `Sprache ${sprache}`);
      assert.ok(text.endsWith(`${KI_HINWEIS_3488[sprache]}${ZUSAMMENFASSUNG_3488[sprache]}`), `Sprache ${sprache}: ganzer KI-Satz am Ende`);
    }
  });

  it("E2: leerer Name -> Ersatzname, nie eine leere Stelle", async () => {
    const leer = namensStore3488("   ");
    assert.ok((await vorspann3488(anrufIn3488("de"), leer)).includes("ich bin der KI-Assistent von meinem Auftraggeber,"));
    const koerper = await koerperFuer({ call: anrufIn3488("de"), store: leer });
    for (const datei of AGENT_DATEIEN) {
      const karte = karteGesprochen3488(koerper, "de", datei);
      assert.ok(karte.includes("ich bin der KI-Assistent von meinem Auftraggeber,"), `${datei}: ${karte}`);
    }
  });

  it("G6: ein Name mit Satzzeichen steht im KI-Satz, auch ein Fragezeichen im Namen bricht den Waechter nicht", async () => {
    const mitPunkt = await vorspann3488(anrufIn3488("de"), namensStore3488("Dr. M. Müller"));
    assert.ok(mitPunkt.includes("ich bin der KI-Assistent von Dr. M. Müller,"), mitPunkt);
    const mitFrage = await vorspann3488(anrufIn3488("de"), namensStore3488("Max Wer?"));
    assert.ok(mitFrage.includes("ich bin der KI-Assistent von Max Wer?,"), mitFrage);
    waechterStart3488(mitFrage, `ich bin der KI-Assistent von Max Wer?, und ich fasse das Gespräch für ${FIRST_NAME} zusammen.`);
  });

  it("E6 G1: ohne KI-Satz, doppelter KI-Satz, KI-Satz ohne Namen und Frage davor brechen ab", () => {
    for (const text of [
      `${ANLASS_3488} Das Gespräch wird für meinen Auftraggeber zusammengefasst.`,
      `${ANLASS_3488} ${KI_SATZ_3488} ${KI_SATZ_3488}`,
      `${ANLASS_3488} ich bin der KI-Assistent.`,
      `Haben Sie kurz Zeit? ${ANLASS_3488} ${KI_SATZ_3488}`,
      `${ANLASS_3488} ich bin der KI-Assistent von `,
    ]) {
      assert.throws(() => waechterStart3488(text), /KI-Satz vor der ersten Frage/, text);
    }
  });

  it("E6: ohne KI-Satz dieses Anrufs (leer) bricht der Anrufstart ab, auch wenn der Text vollstaendig ist", () => {
    assert.throws(() => waechterStart3488(`${ANLASS_3488} ${KI_SATZ_3488}`, ""), /KI-Satz vor der ersten Frage/);
  });

  it("E6: KI-Satz nur am Ende und KI-Satz zuerst gehen durch", () => {
    for (const text of [
      `${ANLASS_3488} ${KI_SATZ_3488}`,
      `${KI_SATZ_3488} ${ANLASS_3488}`,
    ]) {
      assert.doesNotThrow(() => waechterStart3488(text), text);
    }
  });

  it("G3: eine ausdrückliche Anrufsprache gilt auch für den KI-Satz, nicht das Land der Nummer", async () => {
    const text = await vorspann3488(anrufIn3488("en", { to: ZIEL_JE_SPRACHE.de }));
    assert.equal(text, await vorspann3488(anrufIn3488("en")));
    assert.ok(text.includes(KI_HINWEIS_3488.en), text);
  });

  it("E7 G4: Anruf an die eigene Nummer spricht die gespeicherte Zeile unveraendert, auch die Voicemail eines Dritt-Anrufs traegt sie ohne angehaengte Frage", async () => {
    const zeile = begruessungszeile(GESPEICHERTE_ZEILE_3488);
    const eigene = { ...anrufIn3488("de", { calleeIsOwner: true, goal: "Termin vereinbaren" }), ...zeile };
    const text = await vorspann3488(eigene);
    assert.equal(text, `Hey, hier ist Hermes, dein KI-Assistent. ${GESPEICHERTE_ZEILE_3488}`);
    const koerper = await koerperFuer({ call: eigene });
    assert.equal(uebersteuerungVon(koerper).agent.first_message, text);
    const dritt = await koerperFuer({ call: { ...anrufIn3488("de", { goal: "Termin vereinbaren" }), ...zeile } });
    const voicemail = variablenVon(dritt).voicemail_line;
    assert.ok(voicemail.startsWith(LOCALES.de.disclosure(OWNER_NAME)), voicemail);
    assert.ok(voicemail.includes(`${GESPEICHERTE_ZEILE_3488} Ich versuche es später noch einmal.`), voicemail);
    assert.ok(!voicemail.includes("Wie sieht es damit aus?"), voicemail);
  });
});

const GESPEICHERTE_ZEILE_3488 = "Ich rufe an wegen der neuesten Nachrichten.";
const ANLASS_3488 = "Hallo, hier ist Hermes. Ich rufe an, um einen Termin zu vereinbaren –";
const KI_SATZ_3488 = "ich bin der KI-Assistent von Max, und ich fasse das Gespräch für Max zusammen.";

function waechterStart3488(eroeffnung, kiHinweis = KI_SATZ_3488) {
  const body = {
    agent_id: "pin-agent",
    to_number: "+491737250000",
    conversation_initiation_client_data: {
      dynamic_variables: { eroeffnung, opening_line: GESPEICHERTE_ZEILE_3488 },
      conversation_config_override: { agent: { language: "de" } },
    },
  };
  return assertEroeffnungGeprueft(body, WAECHTER_CALL_ID, { calleeIsOwner: false, kiHinweis });
}

describe("EROEFFNUNG-3735: Variable eroeffnung am Anrufstart", () => {
  it("Anruf an den Besitzer traegt die Besitzer-Eroeffnung, die auch als erste Nachricht gesprochen wird", async () => {
  const daten = rumpfVon(await koerperFuer({ call: ownerZiel("de") }));
  assert.equal(
    daten.dynamic_variables.eroeffnung,
    "Hey, hier ist Hermes, dein KI-Assistent. Es geht um Folgendes: Termin vereinbaren.",
  );
  assert.equal(daten.conversation_config_override.agent.first_message, daten.dynamic_variables.eroeffnung);
  });

  it("weicht die Anrufsprache von der Offenlegungssprache ab, ist die Variable die gesprochene erste Nachricht", async () => {
  const daten = rumpfVon(await koerperFuer({ call: fremdZiel("fr") }));
  assert.equal(
    daten.dynamic_variables.eroeffnung,
    "Bonjour, ici Hermes. Voici l'objet de mon appel : Termin vereinbaren – je suis l'assistant IA de Pin Testowner, et je résume cette conversation pour Pin.",
  );
  assert.equal(daten.conversation_config_override.agent.first_message, undefined);
  });

  it("nur der Schlusspunkt des Anlasses faellt weg, Punkte mitten im Anlass bleiben", async () => {
  const daten = rumpfVon(await koerperFuer({ call: mitZeile({ ...fremdZiel(), goal: "Termin am 3. Mai klären..." }) }));
  assert.equal(
    daten.dynamic_variables.eroeffnung,
    "Hallo, hier ist Hermes. Es geht um Folgendes: Termin am 3. Mai klären – ich bin der KI-Assistent von Pin Testowner, und ich fasse das Gespräch für Pin zusammen.",
  );
  });
});

it("Anrufstart: today stammt aus der Uhr, in der Zone des Auftraggebers", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 1, 23, 30) });
  const daten = rumpfVon(await koerperFuer({ call: fremdZiel() }));
  assert.equal(daten.dynamic_variables.today, "Friday, 2 January 2026");
});

const BEZIEHUNG_OWNER_ANRUF_DE = [
    "",
    "THIS CALL IS AN EXCEPTION - YOU ARE DIALLING YOUR OWN PRINCIPAL'S OWN NUMBER:",
    "This number is Pin Testowner's own number, so you are expected to be speaking with Pin Testowner - not with a third party on their behalf. Wherever anything else in these instructions distinguishes \"the other party\" from \"your principal\", treat both as the same person for this call.",
    "Do not introduce yourself as an assistant acting for someone. Do not say that this conversation will be summarised for anyone. Never speak about your principal in the third person - speak to them.",
    "Address them directly, by their first name, in the informal register their language offers.",
    "After your opening, say nothing more until the other person has answered. Never ask whether they are still there or can hear you; if it stays quiet, keep waiting.",
    "There is no message to pass on: if something is unclear, ask them directly. If they ask you something your instructions do not answer, call get_consult and put the question to their assistant instead of saying you do not know.",
    "IF THE PERSON WHO ANSWERED IS NOT Pin Testowner: say this sentence immediately, word for word, before anything else - \"Guten Tag, hier spricht ein KI-Assistent im Auftrag von Pin Testowner. Das Gespräch wird für meinen Auftraggeber zusammengefasst.\" - and from then on run the call exactly as a normal call made on Pin Testowner's behalf: third person, message-taking, no informal address. This applies whenever they say they are someone else, or it becomes clear they are, even mid-call. Never leave a person who is not Pin Testowner unaware that they are talking to an AI.",
  ].join("\n");

const MANDAT_OHNE_SPIELRAUM = "You do NOT book appointments firmly. You take an appointment request down as a message with all details: day, time, and how long it's valid.";

describe("OC-P2-G: Mandat und Beziehung gehen wortgleich an ElevenLabs", () => {
  it("OC-P2-G1: Owner-Anruf (de) - callee_relation ist byte-gleich der festgeschriebene Abschnitt", async () => {
    const variablen = variablenVon(await koerperFuer({ call: ownerZiel("de") }));

    assert.equal(variablen.callee_relation, BEZIEHUNG_OWNER_ANRUF_DE);
  });

  it("OC-P2-G2: Anruf ohne Mandat - mandate ist die Buchungsgrenze ohne Spielraum, byte-gleich", async () => {
    const variablen = variablenVon(await koerperFuer({ call: { ...fremdZiel(), mandate: null } }));

    assert.equal(variablen.mandate, MANDAT_OHNE_SPIELRAUM);
  });

  it("OC-P2-G3: nur Ausweich-Reihenfolge, kein Spielraum - mandate ist Reihenfolge plus Buchungsgrenze ohne Spielraum", async () => {
    const call = { ...fremdZiel(), mandate: { fallback_order: "Erst Dienstag, dann Mittwoch" } };
    const variablen = variablenVon(await koerperFuer({ call }));

    assert.equal(variablen.mandate, `Erst Dienstag, dann Mittwoch\n${MANDAT_OHNE_SPIELRAUM}`);
  });
});
