import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { test } from "node:test";

import { AGENT_DATEIEN, agentKonfig, werkzeugDateiPfad } from "../helpers/el-vorlage-variablen.mjs";

const CONSULT_TOOL = "get_consult";

const WERKZEUG_REL = `${dirname(werkzeugDateiPfad(CONSULT_TOOL))}/`;
const WERKZEUGE = readdirSync(WERKZEUG_REL)
  .filter((datei) => datei.endsWith(".json"))
  .map((datei) => JSON.parse(readFileSync(`${WERKZEUG_REL}${datei}`, "utf8")));

const promptObject = (datei) => agentKonfig(datei).agent.prompt;
const promptText = (datei) => promptObject(datei).prompt;
const languageDetection = (datei) => promptObject(datei).built_in_tools?.language_detection;
const declaredToolNames = () => WERKZEUGE.map((werkzeug) => werkzeug.name).sort();
const toolEntry = (name) => WERKZEUGE.find((werkzeug) => werkzeug.name === name) ?? {};

for (const datei of AGENT_DATEIEN) {
  test(`Werkzeuge ${datei}: jedes Werkzeug haengt genau einmal am Agenten`, () => {
    const ids = promptObject(datei).tool_ids;
    assert.ok(Array.isArray(ids), `${datei}: prompt.tool_ids ist eine Liste`);
    assert.ok(WERKZEUGE.length > 0, `${WERKZEUG_REL} enthaelt Werkzeuge`);
    assert.equal(
      ids.length,
      WERKZEUGE.length,
      `${datei}: am Agenten haengen mehr oder weniger Werkzeuge, als ${WERKZEUG_REL} beschreibt. ` +
        "Ein fehlendes kann der Agent im Gespraech nicht rufen, ein zusaetzliches kennt hier niemand.",
    );
    assert.equal(new Set(ids).size, ids.length, `${datei}: eine Werkzeug-Kennung haengt doppelt am Agenten`);
  });
}

const CONSULT_BODY_SCHEMA_KEY = "request_body_schema";
const CONSULT_UNBELEGTER_SCHEMA_KEY = "body_params_schema";
const CONSULT_CONVERSATION_KEY = "conversation_id";
const CONSULT_SYSTEM_VARIABLE = "system__conversation_id";
const CONSULT_HANDLER_REL = "src/anrufe/routen/webhooks-elevenlabs.ts";
const CONSULT_REL = `${WERKZEUG_REL}${CONSULT_TOOL}.json`;

const consultApiSchema = () => toolEntry(CONSULT_TOOL).api_schema ?? {};

test("Werkzeug-Inventar: get_consult schickt die Gespraechskennung mit, die der Webhook liest", () => {
  const apiSchema = consultApiSchema();

  assert.equal(
    apiSchema[CONSULT_UNBELEGTER_SCHEMA_KEY],
    undefined,
    `${CONSULT_REL}: api_schema traegt wieder "${CONSULT_UNBELEGTER_SCHEMA_KEY}". Dieser Name steht in der OpenAPI-Spezifikation des Anbieters nirgends - was darunter deklariert wird, erreicht das Konto nie.`,
  );

  const schema = apiSchema[CONSULT_BODY_SCHEMA_KEY];
  assert.equal(
    typeof schema,
    "object",
    `${CONSULT_REL}: api_schema.${CONSULT_BODY_SCHEMA_KEY} fehlt - dann deklariert das Werkzeug keinen einzigen Parameter und der Anbieter sendet einen leeren Koerper.`,
  );

  const kennung = schema.properties?.[CONSULT_CONVERSATION_KEY];
  assert.ok(
    kennung,
    `${CONSULT_REL}: der Parameter "${CONSULT_CONVERSATION_KEY}" fehlt in api_schema.${CONSULT_BODY_SCHEMA_KEY}.properties. ${CONSULT_HANDLER_REL} bindet die Rueckfrage ueber genau diesen Schluessel an den laufenden Anruf - ohne ihn antwortet der Server 404 kein_laufender_anruf, so am 18.08.2026 zweimal in einem echten Anruf gemessen.`,
  );

  assert.equal(
    kennung.dynamic_variable,
    CONSULT_SYSTEM_VARIABLE,
    `${CONSULT_REL}: "${CONSULT_CONVERSATION_KEY}" wird nicht aus ${CONSULT_SYSTEM_VARIABLE} gefuellt. Ohne dynamic_variable muesste das MODELL die Kennung liefern - es kennt sie nicht und wuerde sie erfinden.`,
  );

  assert.equal(
    kennung.description,
    undefined,
    `${CONSULT_REL}: "${CONSULT_CONVERSATION_KEY}" traegt description NEBEN dynamic_variable - das Anbieter-Schema nennt beide ausdruecklich gegenseitig ausschliessend.`,
  );
});

const TENANT_TOKEN_KEY = "tenant_token";
const TENANT_TOKEN_VARIABLE = "tenant_token";

test("Werkzeug-Inventar: beide Werkzeuge schicken die Mandanten-Dimension mit, die der Webhook prueft (SEC-P4)", () => {
  for (const werkzeug of declaredToolNames()) {
    const schema = toolEntry(werkzeug).api_schema?.[CONSULT_BODY_SCHEMA_KEY];
    const parameter = schema?.properties?.[TENANT_TOKEN_KEY];
    const rel = `${WERKZEUG_REL}${werkzeug}.json`;
    assert.ok(
      parameter,
      `${rel}: "${TENANT_TOKEN_KEY}" fehlt. Der Aufruf traegt dann keine Mandanten-Dimension, und das eine geteilte Geheimnis erreicht wieder jeden laufenden Anruf jedes Mandanten.`,
    );
    assert.equal(
      parameter.dynamic_variable,
      TENANT_TOKEN_VARIABLE,
      `${rel}: "${TENANT_TOKEN_KEY}" wird nicht aus der dynamischen Variablen ${TENANT_TOKEN_VARIABLE} gefuellt - ohne dynamic_variable muesste das MODELL den Wert liefern, es kennt ihn nicht.`,
    );
    assert.equal(
      parameter.description,
      undefined,
      `${rel}: "${TENANT_TOKEN_KEY}" traegt description NEBEN dynamic_variable - das Anbieter-Schema nennt beide ausdruecklich gegenseitig ausschliessend.`,
    );
    assert.ok(
      !(schema.required ?? []).includes(TENANT_TOKEN_KEY),
      `${rel}: "${TENANT_TOKEN_KEY}" steht unter required - ein Anruf, der VOR dem Push gestartet wurde, traegt den Wert nicht, und ein dynamic_variable-Parameter wird nie vom Modell geliefert.`,
    );
  }
});

const ONLY_AT_START_KEY = "only_at_conversation_start";
const onlyAtStartAnywhere = (node) => {
  if (node === null || typeof node !== "object") return false;
  if (node[ONLY_AT_START_KEY] === true) return true;
  return Object.values(node).some((child) => onlyAtStartAnywhere(child));
};

const LOCK_SENTENCE = "Speak only in this language";

for (const datei of AGENT_DATEIEN) {
  test(`Sprachwechsel ${datei}: language_detection gilt den ganzen Anruf, und der Prompt sperrt keine Sprache`, () => {
    const detection = languageDetection(datei);
    assert.ok(
      detection !== null && typeof detection === "object",
      `${datei}: prompt.built_in_tools.language_detection traegt eine Konfiguration - ` +
        "ohne das Werkzeug erkennt niemand, dass die Gegenseite die Sprache gewechselt hat.",
    );

    assert.equal(
      onlyAtStartAnywhere(detection),
      false,
      `${datei}: ${ONLY_AT_START_KEY} steht unter language_detection auf true - dann ` +
        "erkennt das Werkzeug den Wechsel nur beim Gespraechsstart.",
    );

    assert.ok(
      !promptText(datei).toLowerCase().includes(LOCK_SENTENCE.toLowerCase()),
      `${datei}: der Prompt traegt "${LOCK_SENTENCE}". Ein Prompt, der den ` +
        "Sprachwechsel verbietet, und ein System-Werkzeug, das ihn leistet, arbeiten gegeneinander.",
    );
  });
}
