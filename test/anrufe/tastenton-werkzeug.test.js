import assert from "node:assert/strict";
import { test } from "node:test";

import { AGENT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const TOOL_NAME = "play_keypad_touch_tone";

for (const datei of AGENT_DATEIEN) {
  const tool = () => {
    const { prompt } = agentKonfig(datei).agent;
    return prompt.built_in_tools[TOOL_NAME];
  };
  const description = () => (tool()?.description ?? "").toLowerCase();

  test(`${datei}: Tastenton-Werkzeug: der Anruf-Agent hat das Systemwerkzeug des Sprachanbieters`, () => {
    assert.equal(tool()?.type, "system");
    assert.equal(tool()?.name, TOOL_NAME);
    assert.equal(tool()?.params?.system_tool_type, TOOL_NAME);
    assert.equal(tool()?.interruption_mode, "allow");
  });

  test(`${datei}: Tastenton-Werkzeug: die Beschreibung erlaubt den Einsatz nur im automatischen Menue`, () => {
    assert.match(description(), /only while an automated menu/);
    assert.match(description(), /explicitly (asks|tells)/);
  });

  test(`${datei}: Tastenton-Werkzeug: Stern und Raute nur, wenn die Ansage sie nennt`, () => {
    assert.match(description(), /\* or # only if the announcement names/);
  });

  test(`${datei}: Tastenton-Werkzeug: ausserhalb des Menues und gegenueber Menschen verboten, kein Raten`, () => {
    assert.match(description(), /never use this outside an automated menu/);
    assert.match(description(), /never to guess/);
    assert.match(description(), /person/);
  });
}
