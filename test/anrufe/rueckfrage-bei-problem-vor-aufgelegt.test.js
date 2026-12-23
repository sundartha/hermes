import assert from "node:assert/strict";
import { test } from "node:test";

import { PROMPT_WORTLAUT_DATEIEN, agentKonfig, ladeWerkzeug } from "../helpers/el-vorlage-variablen.mjs";

const sectionOf = (prompt, heading) =>
  prompt
    .split("\n\n")
    .filter((section) => section.startsWith(heading))
    .join("\n\n");

for (const datei of PROMPT_WORTLAUT_DATEIEN) {
  const prompt = () => agentKonfig(datei).agent.prompt.prompt;

  test(`${datei}: Problem im Anruf: Prompt verlangt get_consult vor Nachricht und Auflegen`, () => {
    const section = sectionOf(prompt(), "CONSULT TOOL (get_consult):");
    assert.match(section, /no suitable appointment/);
    assert.match(section, /unclear or missing details/);
    assert.match(section, /outside your mandate/);
    assert.match(section, /BEFORE you take a message and BEFORE you hang up, at most once per call/);
  });

  test(`${datei}: Problem im Anruf: CLOSING-Ausnahme verbietet Verabschiedung und Auflegen vor der Rueckfrage`, () => {
    const section = sectionOf(prompt(), "CLOSING EXCEPTION (get_consult):");
    assert.match(
      section,
      /EXCEPTION to CLOSING: while reaching your principal is "available" and a blocking problem is still unsolved, do not say goodbye and do not hang up before you have put the question to your principal once with get_consult\./,
    );
  });
}

test("Werkzeugbeschreibung von get_consult erlaubt den Aufruf bei Problemfaellen", () => {
  const { description } = ladeWerkzeug("get_consult");
  assert.doesNotMatch(description, /sparingly/);
  assert.doesNotMatch(description, /Use ONLY when a missing detail blocks the task/);
  assert.match(description, /blocking problem/);
});
