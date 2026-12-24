import assert from "node:assert/strict";
import { test } from "node:test";

import { AGENT_DATEIEN, agentKonfig, ladeWerkzeug } from "../helpers/el-vorlage-variablen.mjs";
import { HOECHSTZAHL } from "../helpers/hoechstzahl-in-texten.mjs";

const abschnittTools = (prompt) => {
  const [, abToolsUeberschrift = ""] = prompt.split("\n# Tools\n");
  return abToolsUeberschrift.split("\n## ")[0];
};

for (const datei of AGENT_DATEIEN) {
  test(`${datei}: der Agent darf beliebig oft zurueckfragen, der Prompt nennt keine Hoechstzahl fuer get_consult`, () => {
    const section = abschnittTools(agentKonfig(datei).agent.prompt.prompt);
    assert.match(section, /get_consult/, "Vorbedingung: der Abschnitt zur Rueckfrage steht im Prompt");
    assert.doesNotMatch(section, HOECHSTZAHL.en);
  });
}

test("Werkzeugbeschreibung von get_consult nennt keine Hoechstzahl fuer Rueckfragen", () => {
  assert.doesNotMatch(ladeWerkzeug("get_consult").description, HOECHSTZAHL.en);
});

test("Werkzeugbeschreibung von get_consult erlaubt den Aufruf bei Problemfaellen", () => {
  const { description } = ladeWerkzeug("get_consult");
  assert.doesNotMatch(description, /sparingly/);
  assert.doesNotMatch(description, /Use ONLY when a missing detail blocks the task/);
  assert.match(description, /blocking problem/);
});
