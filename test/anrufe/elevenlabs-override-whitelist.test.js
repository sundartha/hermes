import assert from "node:assert/strict";
import test from "node:test";

import {
  OVERRIDE_ALLOWED_LEAF_PATHS,
  OVERRIDE_FIRST_MESSAGE_LEAF_PATHS,
  assertEroeffnungGeprueft,
  overrideLeafPaths,
  overrideValueAtPath,
} from "../../src/elevenlabs/eroeffnungs-waechter.ts";
import * as registry from "../../src/elevenlabs/registry.ts";
import { AGENT_DATEIEN, ladeAgentDatei } from "../helpers/el-vorlage-variablen.mjs";
import { fehlerausgabeVonAsync } from "../gemeinsam/fehlerausgabe.js";

const ACCOUNT = Object.freeze({ apiKey: "el-test-geheim-xyz", apiBase: "http://127.0.0.1:1" });
const CALL_ID = "call_whitelist_test_1";
const AGENT_ID = "agent_test_1";
const AGENT_PHONE_NUMBER_ID = "phnum_test_1";
const TO_NUMBER = "+4915000000000";
const ALLOWED_VOICE_ID = "voice_test_1";

function bodyWithOverride(override) {
  return {
    agent_id: AGENT_ID,
    agent_phone_number_id: AGENT_PHONE_NUMBER_ID,
    to_number: TO_NUMBER,
    conversation_initiation_client_data: {
      dynamic_variables: {},
      ...(override === undefined ? {} : { conversation_config_override: override }),
    },
  };
}

test("EL-OVERRIDE ROTPROBE: ein DRITTES Feld im Override-Objekt wird abgelehnt, kein Netzaufruf", async () => {
  const body = bodyWithOverride({
    agent: { language: "en" },
    tts: { voice_id: ALLOWED_VOICE_ID },
    asr: { keywords: ["boese"] },
  });

  const fehlerZeilen = await fehlerausgabeVonAsync(async () => {
    assert.throws(
      () => assertEroeffnungGeprueft(body, CALL_ID, {}),
      /asr\.keywords/,
      "der Anrufstart darf NICHT gelingen, wenn das Override-Objekt einen dritten Pfad traegt",
    );
  });

  const geloggt = fehlerZeilen.join("\n");
  assert.match(geloggt, /asr\.keywords/, "der verbotene Pfad muss im Fehlerebene-Log stehen");
  assert.match(geloggt, new RegExp(CALL_ID), "die Anruf-Kennung muss im Log stehen");
  assert.ok(!geloggt.includes(ACCOUNT.apiKey), "der API-Schluessel darf NIE im Log stehen (Regel 4/5)");
});

test("EL-OVERRIDE: nur die zwei erlaubten Pfade -> der Anrufstart geht durch (Positiv-Kontrolle)", async () => {
  const body = bodyWithOverride({
    agent: { language: "en" },
    tts: { voice_id: ALLOWED_VOICE_ID },
  });

  assert.doesNotThrow(() => assertEroeffnungGeprueft(body, CALL_ID, {}), "erlaubter Override");
});

test("EL-OVERRIDE: nur EINER der zwei erlaubten Pfade gesetzt -> geht ebenfalls durch", async () => {
  const body = bodyWithOverride({ tts: { voice_id: ALLOWED_VOICE_ID } });

  assert.doesNotThrow(() => assertEroeffnungGeprueft(body, CALL_ID, {}), "die Whitelist verlangt nicht BEIDE Pfade, nur dass es keine dritten gibt");
});

test("EL-OVERRIDE: kein Override-Objekt -> unveraendertes Bestandsverhalten (heutiger Anrufstart)", async () => {
  const body = bodyWithOverride(undefined);

  assert.doesNotThrow(() => assertEroeffnungGeprueft(body, CALL_ID, {}), "der heutige Anrufstart (kein Override-Objekt) bleibt unveraendert");
});

test("EL-OVERRIDE: ein verbotener Pfad NEBEN einem erlaubten, im selben Zweig verschachtelt, wird abgelehnt", async () => {
  const body = bodyWithOverride({
    agent: { language: "en", first_message: "Hallo, hier spricht jemand anderes." },
  });

  assert.throws(
    () => assertEroeffnungGeprueft(body, CALL_ID, {}),
    /agent\.first_message/,
  );
});

test("EL-OVERRIDE: ein Override, das kein Objekt ist, wird abgelehnt statt stillschweigend durchzugehen", async () => {
  const body = bodyWithOverride("agent_soll_englisch_sprechen");

  assert.throws(() => assertEroeffnungGeprueft(body, CALL_ID, {}));
});

test("EL-OVERRIDE: ein leeres Override-Objekt setzt nichts und geht durch", async () => {
  const body = bodyWithOverride({});

  assert.doesNotThrow(() => assertEroeffnungGeprueft(body, CALL_ID, {}), "ein leeres Objekt setzt keinen Pfad - nichts zu verbieten");
});

const KI_SATZ = "ich bin der KI-Assistent von Jonas Beispiel, und ich fasse das Gespräch für Jonas zusammen.";
const KI_ANREDE = "Hey, hier ist Hermes, dein KI-Assistent.";
const MIT_KI_SATZ = `Hallo, hier ist Hermes. Es geht um Folgendes: Termin vereinbaren – ${KI_SATZ}`;
const dritter = { calleeIsOwner: false, kiHinweis: KI_SATZ };
const eigeneNummer = { calleeIsOwner: true, kiHinweis: KI_ANREDE };

const ERSTER_SATZ_WENN_ELEVENLABS_WAEHLT = [
  { fall: "ein Dritter hört den KI-Satz", angerufener: dritter, satz: MIT_KI_SATZ, erlaubt: true },
  { fall: "ein Dritter hört keinen KI-Satz", angerufener: dritter, satz: "Hallo, hier ist Hermes. Es geht um einen Termin.", erlaubt: false },
  { fall: "ein Dritter wird vor dem KI-Satz etwas gefragt", angerufener: dritter, satz: `Hallo, haben Sie kurz Zeit? Ach ja, ${KI_SATZ}`, erlaubt: false },
  { fall: "der erste Satz an einen Dritten fehlt", angerufener: dritter, satz: undefined, erlaubt: false },
  { fall: "der erste Satz an einen Dritten ist leer", angerufener: dritter, satz: "", erlaubt: false },
  { fall: "die bestätigte eigene Nummer hört die direkte Anrede mit KI-Hinweis", angerufener: eigeneNummer, satz: `${KI_ANREDE} Es geht um Folgendes: Termin vereinbaren.`, erlaubt: true },
  { fall: "die bestätigte eigene Nummer hört keinen KI-Hinweis", angerufener: eigeneNummer, satz: "Hey, es geht um Folgendes: Termin vereinbaren.", erlaubt: false },
];

function auftragMitErstemSatz(satz) {
  const body = bodyWithOverride({ agent: { language: "de", ...(satz === undefined ? {} : { first_message: satz }) } });
  body.conversation_initiation_client_data.dynamic_variables = { eroeffnung: MIT_KI_SATZ, opening_line: "Es geht um Folgendes: Termin vereinbaren." };
  return body;
}

for (const { fall, angerufener, satz, erlaubt } of ERSTER_SATZ_WENN_ELEVENLABS_WAEHLT) {
  test(`Wählt ElevenLabs den Anruf und ${fall}, ist der Auftrag ${erlaubt ? "erlaubt" : "verboten"}`, () => {
    const pruefe = () => assertEroeffnungGeprueft(auftragMitErstemSatz(satz), CALL_ID, { ...angerufener, elevenLabsWaehlt: true });
    if (erlaubt) assert.doesNotThrow(pruefe);
    else assert.throws(pruefe, /KI-Satz/);
  });
}

test("Auf dem heutigen Weg bleibt ein erster Satz des Agenten an einen Dritten verboten, auch mit KI-Satz", () => {
  assert.throws(() => assertEroeffnungGeprueft(auftragMitErstemSatz(MIT_KI_SATZ), CALL_ID, dritter), /agent\.first_message/);
});

function truePfade(wert, prefix = []) {
  if (wert === true) return [prefix.join(".")];
  if (wert === false) return [];
  const istObjekt = wert !== null && typeof wert === "object" && !Array.isArray(wert);
  if (!istObjekt) return [];
  return Object.entries(wert).flatMap(([schluessel, kind]) => truePfade(kind, [...prefix, schluessel]));
}

const VOM_AUFTRAG_GESETZT = ["agent.first_message", "agent.language", "conversation.max_duration_seconds", "tts.voice_id"];

for (const datei of AGENT_DATEIEN) {
  test(`${datei}: Der Agent lässt genau die vier Angaben überschreiben, die Hermes je Anruf setzt: erster Satz, Sprache, Höchstdauer und Stimme`, () => {
    const { overrides } = ladeAgentDatei(datei).platform_settings;
    assert.deepEqual(truePfade(overrides.conversation_config_override).toSorted(), VOM_AUFTRAG_GESETZT);
  });
}

function auftragMitHoechstdauer() {
  const body = auftragMitErstemSatz(MIT_KI_SATZ);
  body.conversation_initiation_client_data.conversation_config_override.conversation = { max_duration_seconds: 720 };
  return body;
}

test("Wählt ElevenLabs den Anruf, darf der Auftrag die Höchstdauer des Gesprächs setzen", () => {
  assert.doesNotThrow(() => assertEroeffnungGeprueft(auftragMitHoechstdauer(), CALL_ID, { ...dritter, elevenLabsWaehlt: true }));
});

for (const [angerufener, kontext] of [["einem Dritten", dritter], ["der bestätigten eigenen Nummer", eigeneNummer]]) {
  test(`Auf dem heutigen Weg bleibt eine Höchstdauer im Startinhalt bei ${angerufener} verboten, dort begrenzt Telnyx das Gespräch`, () => {
    assert.throws(() => assertEroeffnungGeprueft(auftragMitHoechstdauer(), CALL_ID, kontext), /conversation\.max_duration_seconds/);
  });
}

test("EL-OVERRIDE TEIL 3: agent.first_message steht nur in der Owner-Menge, nie in der Basis-Menge", () => {
  assert.ok(
    OVERRIDE_FIRST_MESSAGE_LEAF_PATHS.includes("agent.first_message"),
    "agent.first_message gehoert in die OWNER-Menge - sonst waere die Owner-Eroeffnung gar nicht sendbar",
  );
  assert.ok(
    !OVERRIDE_ALLOWED_LEAF_PATHS.includes("agent.first_message"),
    "agent.first_message darf NIE in der Basis-Menge stehen - sonst koennte ein Fremd-Anruf die Offenlegung uebersteuern",
  );
});

test("EL-OVERRIDE: overrideValueAtPath liest Blaetter im Pfadformat der Whitelist, fehlende Zweige ergeben undefined", () => {
  const override = { agent: { first_message: "Hallo", language: "de" } };
  const faelle = [
    ["agent.first_message", "Hallo"],
    ["agent.language", "de"],
    ["tts.voice_id", undefined],
    ["agent.first_message.text", undefined],
  ];
  for (const [pfad, erwartet] of faelle) assert.equal(overrideValueAtPath(override, pfad), erwartet, pfad);
});

const BLATT_TABELLE = [
  [null, ["a", "b"], ["a.b"]],
  [5, ["a"], ["a"]],
  ["text", ["a"], ["a"]],
  [[1, 2], ["a"], ["a"]],
  [{}, ["a"], []],
  [{ x: { y: 1 }, z: null }, [], ["x.y", "z"]],
  [null, [], []],
  [5, [], []],
  [[], [], []],
];

for (const [wert, vorsatz, erwartet] of BLATT_TABELLE) {
  test(`convai: overrideLeafPaths(${JSON.stringify(wert)}, ${JSON.stringify(vorsatz)}) ergibt ${JSON.stringify(erwartet)}`, () => {
    assert.deepEqual(overrideLeafPaths(wert, vorsatz), erwartet);
  });
}

const ID_TABELLE = [
  [undefined, null],
  [null, null],
  ["", null],
  [0, null],
  [false, null],
  ["conv_1", "conv_1"],
  [7, 7],
];

for (const [id, erwartet] of ID_TABELLE) {
  test(`convai: eine Anbieter-Kennung ${JSON.stringify(id)} wird zu ${JSON.stringify(erwartet)}`, async () => {
    const antwort = await registry.elevenlabsNummernKonto().createPhoneNumber({
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ phone_number_id: id }) }),
      account: ACCOUNT,
      body: {},
    });
    assert.deepEqual(antwort, { phoneNumberId: erwartet });
  });
}

test("convai: ohne Antwortkoerper ist die Kennung null", async () => {
  const antwort = await registry.elevenlabsNummernKonto().createPhoneNumber({
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => null }),
    account: ACCOUNT,
    body: {},
  });
  assert.deepEqual(antwort, { phoneNumberId: null });
});

test("EL-OVERRIDE: ohne Angabe zum Angerufenen gilt er nicht als Owner, first_message wird abgelehnt", async () => {
  const body = bodyWithOverride({ agent: { language: "en", first_message: "Hallo, hier spricht jemand anderes." } });

  const fehlerZeilen = await fehlerausgabeVonAsync(async () => {
    assert.throws(() => assertEroeffnungGeprueft(body, CALL_ID, {}), /agent\.first_message/);
  });

  assert.ok(fehlerZeilen.some((zeile) => zeile.includes("agent.first_message")));
});

test("EL-OVERRIDE: der Anbieter-Zugang kennt keinen Anrufstart am SIP-Trunk vorbei am Eroeffnungs-Waechter, der Ergebnisabruf bleibt", () => {
  const konto = registry.elevenlabsConvai();

  for (const zugang of [registry, konto]) {
    assert.equal(zugang.startOutboundCall, undefined);
    assert.equal(zugang.startResultOf, undefined);
  }
  assert.equal(typeof konto.fetchConversation, "function");
});
