import assert from "node:assert/strict";
import { test } from "node:test";

import { PROMPT_WORTLAUT_DATEIEN, agentKonfig, ladeWerkzeug } from "../helpers/el-vorlage-variablen.mjs";
import { HOECHSTZAHL } from "../helpers/hoechstzahl-in-texten.mjs";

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
    assert.match(section, /BEFORE you take a message and BEFORE you hang up/);
  });

  test(`${datei}: Problem im Anruf: CLOSING-Ausnahme verbietet Verabschiedung und Auflegen vor der Rueckfrage`, () => {
    const section = sectionOf(prompt(), "CLOSING EXCEPTION (get_consult):");
    assert.match(
      section,
      /EXCEPTION to CLOSING: while reaching your principal is "available" and a blocking problem is still unsolved, do not say goodbye and do not hang up before you have put the question to your principal once with get_consult\./,
    );
  });
}

const abschnittTools = (prompt) => {
  const [, abToolsUeberschrift = ""] = prompt.split("\n# Tools\n");
  return abToolsUeberschrift.split("\n## ")[0];
};

const RUECKFRAGE_ABSCHNITT = {
  "staging.json": abschnittTools,
  "produktion.json": (prompt) => sectionOf(prompt, "CONSULT TOOL (get_consult):"),
};

for (const [datei, abschnittVon] of Object.entries(RUECKFRAGE_ABSCHNITT)) {
  test(`${datei}: der Agent darf beliebig oft zurueckfragen, der Prompt nennt keine Hoechstzahl fuer get_consult`, () => {
    const section = abschnittVon(agentKonfig(datei).agent.prompt.prompt);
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
