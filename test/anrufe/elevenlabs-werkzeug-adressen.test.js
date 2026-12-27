import assert from "node:assert/strict";
import test from "node:test";
import {
  ELEVENLABS_CONSULT_PATH,
  ELEVENLABS_LOOKUP_PATH,
} from "../../src/anrufe/routen/webhooks-elevenlabs.ts";
import { WERKZEUG_NAMEN, ladeWerkzeug } from "../helpers/el-vorlage-variablen.mjs";

const HOST_VARIABLE = "{{system__env_hermes_host}}";
const HOST_JE_DATEI = Object.freeze({
  "produktion.json": "app.sundartha.com",
  "staging.json": "hermes-staging.example",
});
const BEDIENTE_PFADE = Object.freeze({
  get_consult: ELEVENLABS_CONSULT_PATH,
  look_up: ELEVENLABS_LOOKUP_PATH,
});
const TOKEN_HEADER = "x-hermes-tool-token";

function apiSchemas(datei) {
  return WERKZEUG_NAMEN.map((name) => [name, ladeWerkzeug(name, datei)])
    .filter(([, werkzeug]) => werkzeug.type === "webhook")
    .map(([name, werkzeug]) => [name, werkzeug.api_schema]);
}

for (const [datei, host] of Object.entries(HOST_JE_DATEI)) {
  test(`EL-WERKZEUG-ADRESSEN a: jede Werkzeug-Adresse des Agenten aus ${datei} zeigt auf den Host seiner Umgebung und den bedienten Pfad`, () => {
    const schemas = apiSchemas(datei);
    assert.deepEqual(schemas.map(([name]) => name).sort(), Object.keys(BEDIENTE_PFADE).sort());

    for (const [name, schema] of schemas) {
      const adresse = new URL(schema.url.replace(HOST_VARIABLE, host));
      assert.equal(adresse.protocol, "https:", name);
      assert.equal(adresse.host, host, `${name}: ${schema.url}`);
      assert.equal(adresse.pathname, BEDIENTE_PFADE[name], name);
    }
  });

  test(`EL-WERKZEUG-ADRESSEN b: der Token-Header jedes Werkzeugs aus ${datei} kommt aus der Umgebungsvariablen hermes_tool_token`, () => {
    const schemas = apiSchemas(datei);
    assert.ok(schemas.length > 0, `keine Webhook-Werkzeuge fuer ${datei} unter elevenlabs/tool_configs/`);

    for (const [name, schema] of schemas) {
      assert.deepEqual(
        schema.request_headers[TOKEN_HEADER],
        { env_var_label: "hermes_tool_token" },
        name,
      );
    }
  });
}
