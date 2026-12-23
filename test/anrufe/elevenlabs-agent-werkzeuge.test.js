import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { consultAllowedFor } from "../../src/consult/gate.ts";
import { makeConfigOverrides } from "../helpers.js";
import { AGENT_DATEIEN, agentDateiPfad } from "../helpers/el-vorlage-variablen.mjs";

const CONSULT_TOOL = "get_consult";

const STAGING_ID = "agent_8701m438gxj4fxb8htht7e6fa7eb";
const PRODUKTION_ID = "agent_5301kwkh9vv3ezesf100pggfj9rs";

const WERKZEUG_REL = "elevenlabs/tool_configs/";
const WERKZEUG_ORDNER = new URL(`../../${WERKZEUG_REL}`, import.meta.url);
const lies = (url) => JSON.parse(readFileSync(url, "utf8"));
const WERKZEUGE = readdirSync(WERKZEUG_ORDNER)
  .filter((datei) => datei.endsWith(".json"))
  .map((datei) => lies(new URL(datei, WERKZEUG_ORDNER)));

const DOC_KEY_PREFIX = "_";
const configKeysOf = (obj) =>
  Object.keys(obj ?? {})
    .filter((key) => !key.startsWith(DOC_KEY_PREFIX))
    .sort();

const agentDatei = (datei) => lies(new URL(`../../${agentDateiPfad(datei)}`, import.meta.url));
const promptObject = (datei) => agentDatei(datei).conversation_config?.agent?.prompt;
const promptText = (datei) => promptObject(datei)?.prompt ?? "";
const toolIds = (datei) => promptObject(datei)?.tool_ids;
const builtInTools = (datei) => promptObject(datei)?.built_in_tools;
const languageDetection = (datei) => builtInTools(datei)?.language_detection;
const declaredToolNames = () => WERKZEUGE.map((werkzeug) => werkzeug.name).sort();
const toolEntry = (name) => WERKZEUGE.find((werkzeug) => werkzeug.name === name) ?? {};

const TOOL_FINGERPRINT = ["get_consult", "look_up"];

const PROMPT_FIELD_FINGERPRINT = [
  "built_in_tools",
  "llm",
  "prompt",
  "reasoning_effort",
  "temperature",
  "timezone",
  "tool_ids",
];

const BUILT_IN_TOOL_FINGERPRINT = [
  "end_call",
  "language_detection",
  "play_keypad_touch_tone",
  "voicemail_detection",
];

const DEFERRED_BUILT_IN_TOOL = "play_keypad_touch_tone";

const DRIFT_HINT =
  "Das ist erlaubt - aber nur bewusst: Liste in test/anrufe/elevenlabs-agent-werkzeuge.test.js " +
  "nachziehen UND im Buchhaltungs-Kommentar in einer Zeile begruenden, was dazu kam oder " +
  "wegfiel. Ein Werkzeug, das still auftaucht oder verschwindet, dreht Abnahmekriterien " +
  "gruen oder rot, ohne dass jemand es entschieden hat.";

test("Werkzeug-Inventar: elevenlabs/tool_configs/ fuehrt exakt die gepinnte Menge, in beide Richtungen", () => {
  assert.ok(TOOL_FINGERPRINT.length > 0, "der Fingerprint ist besetzt - sonst misst er nichts");

  assert.deepEqual(
    declaredToolNames(),
    TOOL_FINGERPRINT,
    `Der Werkzeugbestand in ${WERKZEUG_REL} hat sich geaendert. ${DRIFT_HINT}`,
  );
});

for (const datei of AGENT_DATEIEN) {
  test(`Werkzeug-Inventar ${datei}: die Konfigurationsflaeche des Prompts ist gepinnt`, () => {
    assert.deepEqual(
      configKeysOf(promptObject(datei)),
      PROMPT_FIELD_FINGERPRINT,
      `Das prompt-Objekt in ${datei} traegt andere Felder als gepinnt - ein Werkzeug ` +
        `kann auch ueber ein NEUES Feld an den Agenten kommen, ohne in ${WERKZEUG_REL} aufzutauchen. ` +
        DRIFT_HINT,
    );
  });

  test(`Werkzeug-Inventar ${datei}: die eingebauten Werkzeuge sind exakt die gepinnte Menge`, () => {
    assert.ok(
      BUILT_IN_TOOL_FINGERPRINT.length > 0,
      "der Fingerprint ist besetzt - sonst misst er nichts",
    );

    assert.deepEqual(
      configKeysOf(builtInTools(datei)),
      BUILT_IN_TOOL_FINGERPRINT,
      `Die eingebauten Werkzeuge in ${datei} (prompt.built_in_tools) sind andere als ` +
        `gepinnt. ${DRIFT_HINT}`,
    );
  });

  test(`Werkzeug-Inventar ${datei}: ${DEFERRED_BUILT_IN_TOOL} ist aufgenommen, weil Issue 4058 Menue-Anrufe verlangt`, () => {
    const toolNamesEverywhere = [...declaredToolNames(), ...configKeysOf(builtInTools(datei))];

    assert.ok(
      toolNamesEverywhere.includes(CONSULT_TOOL),
      `Messwerkzeug defekt: ${WERKZEUG_REL} wird nicht gelesen`,
    );
    assert.ok(
      configKeysOf(builtInTools(datei)).length > 0,
      `Messwerkzeug defekt: die eingebauten Werkzeuge in ${datei} werden nicht gelesen`,
    );

    assert.ok(
      toolNamesEverywhere.includes(DEFERRED_BUILT_IN_TOOL),
      `${datei} fuehrt ${DEFERRED_BUILT_IN_TOOL} nicht mehr. Issue 4058 verlangt das Tastenton-Werkzeug fuer automatische Menues. ${DRIFT_HINT}`,
    );

    assert.ok(
      BUILT_IN_TOOL_FINGERPRINT.includes(DEFERRED_BUILT_IN_TOOL),
      `Der Pin traegt ${DEFERRED_BUILT_IN_TOOL} nicht mehr. ${DRIFT_HINT}`,
    );
  });

  test(`Werkzeug-Inventar ${datei}: jedes Werkzeug haengt genau einmal am Agenten`, () => {
    const ids = toolIds(datei);
    assert.ok(Array.isArray(ids), `${datei}: prompt.tool_ids ist eine Liste`);
    assert.equal(
      ids.length,
      declaredToolNames().length,
      "Jedes deklarierte Werkzeug haengt genau einmal am Agenten. Mehr Kennungen als " +
        `Werkzeuge heisst: der Agent traegt etwas, das ${WERKZEUG_REL} nicht deklariert. ${DRIFT_HINT}`,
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

const { withConfigOverrides } = makeConfigOverrides(config);

const GATE_CASES = Object.freeze([
  {
    name: "alle drei Faktoren offen",
    master: true,
    channel: true,
    allowConsult: true,
    allowed: true,
  },
  {
    name: "Tenant ohne Rueckfrage-Recht",
    master: true,
    channel: true,
    allowConsult: false,
    allowed: false,
  },
  { name: "Master-Schalter aus", master: false, channel: true, allowConsult: true, allowed: false },
  { name: "Kontext-Kanal aus", master: true, channel: false, allowConsult: true, allowed: false },
]);

const gateAnswerFor = (kase) =>
  withConfigOverrides({ consultEnabled: kase.master, assistantContextEnabled: kase.channel }, () =>
    consultAllowedFor({ allowConsult: kase.allowConsult }),
  );

const SEAM = Object.freeze({
  module: "../../src/elevenlabs/elevenlabs-agent-config.ts",
  export: "outboundAgentConfigFor",
});

async function agentConfigSeam() {
  let module;
  try {
    module = await import(SEAM.module);
  } catch {
    module = null;
  }
  const build = module?.[SEAM.export];
  assert.equal(
    typeof build,
    "function",
    `NOCH NICHT GEBAUT: ${SEAM.module} exportiert ${SEAM.export}({ consultAllowed }) nicht.`,
  );
  return build;
}

async function mitAgentId(agentId, lauf) {
  const ausgehend = config.voice.elevenLabsOutbound;
  const vorher = ausgehend.agentId;
  ausgehend.agentId = agentId;
  try {
    return await lauf();
  } finally {
    ausgehend.agentId = vorher;
  }
}

test("[abgenommen R16] der ElevenLabs-Prompt nennt get_consult nur, wenn das Rueckfrage-Gate es zulaesst", async () => {
  for (const kase of GATE_CASES) {
    assert.equal(gateAnswerFor(kase), kase.allowed, `Gate-Antwort im Fall "${kase.name}"`);
  }

  for (const datei of AGENT_DATEIEN) {
    assert.ok(
      promptText(datei).includes(CONSULT_TOOL),
      `${datei} nennt ${CONSULT_TOOL} im Prompt - diese Kontrolle greift`,
    );
  }

  const build = await agentConfigSeam();
  for (const kase of GATE_CASES) {
    const allowed = gateAnswerFor(kase);
    const built = build({ consultAllowed: allowed });
    assert.equal(
      String(built?.prompt ?? "").includes(CONSULT_TOOL),
      allowed,
      `Fall "${kase.name}": der Prompt nennt ${CONSULT_TOOL} genau dann, wenn das Gate es ` +
        "zulaesst - sonst verspricht der Agent eine Rueckfrage, die nie kommt.",
    );
    assert.equal(
      (built?.toolNames ?? []).includes(CONSULT_TOOL),
      allowed,
      `Fall "${kase.name}": ${CONSULT_TOOL} haengt genau dann am Agenten, wenn das Gate es ` +
        "zulaesst - sonst versucht er einen Aufruf, den der Webhook ablehnt.",
    );
  }
});

test("Agent-Konfiguration: nur bei consultAllowed === true steht get_consult im Prompt und in den Werkzeugen (#3400)", async () => {
  const build = await agentConfigSeam();
  const mit = build({ consultAllowed: true });
  assert.ok(mit.prompt.includes("get_consult"));
  assert.ok(mit.toolNames.includes("get_consult"));
  for (const wert of [false, "true", 1, undefined, null]) {
    const ohne = build({ consultAllowed: wert });
    assert.ok(!ohne.prompt.includes("get_consult"), String(wert));
    assert.ok(!ohne.toolNames.includes("get_consult"), String(wert));
    assert.deepEqual(ohne.toolNames, mit.toolNames.filter((name) => name !== "get_consult"));
  }
});

test("Agent-Konfiguration: Agent-Datei wird gelesen, Platzhalter bleiben, Werkzeuge ohne Dokuschluessel, alles eingefroren (#3400)", async () => {
  const build = await agentConfigSeam();
  const mit = build({ consultAllowed: true });
  const ohne = build({ consultAllowed: false });
  assert.ok(ohne.prompt.length > 0);
  assert.ok(mit.prompt.length > ohne.prompt.length);
  assert.ok(mit.toolNames.length > 1);
  assert.ok(mit.toolNames.every((name) => !name.startsWith("_")));
  const variablen = [...new Set(mit.prompt.match(/\{\{\s*[A-Za-z0-9_]+\s*\}\}/g) ?? [])];
  assert.ok(variablen.length > 0);
  for (const variable of variablen) assert.ok(ohne.prompt.includes(variable), variable);
  assert.ok(Object.isFrozen(mit) && Object.isFrozen(mit.toolNames) && Object.isFrozen(ohne));
});

const EIGENE_DATEI = Object.freeze([
  { name: "ohne eigene Agent-ID", agentId: "", datei: "staging.json" },
  { name: "Staging-Agent", agentId: STAGING_ID, datei: "staging.json" },
  { name: "Produktions-Agent", agentId: PRODUKTION_ID, datei: "produktion.json" },
]);

test("Agent-Konfiguration: beide Gate-Staende liefern den Prompt der eigenen Agent-Datei und die Werkzeuge aus elevenlabs/tool_configs/ (#3400)", async () => {
  const build = await agentConfigSeam();
  for (const { name, agentId, datei } of EIGENE_DATEI) {
    const { mit, ohne } = await mitAgentId(agentId, () => ({
      mit: build({ consultAllowed: true }),
      ohne: build({ consultAllowed: false }),
    }));
    assert.equal(mit.prompt, promptText(datei), name);
    assert.deepEqual([...mit.toolNames].sort(), declaredToolNames(), name);
    const abschnitte = mit.prompt.split("\n\n");
    assert.equal(
      ohne.prompt,
      abschnitte.filter((abschnitt) => !abschnitt.includes("get_consult")).join("\n\n"),
      name,
    );
  }
});
