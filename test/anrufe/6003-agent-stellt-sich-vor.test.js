import assert from "node:assert/strict";
import { test } from "node:test";

import { PROMPT_WORTLAUT_DATEIEN, agentKonfig } from "../helpers/el-vorlage-variablen.mjs";

const prompt = (datei) => agentKonfig(datei).agent.prompt.prompt;

const abschnitt = (datei, name) => {
  const treffer = prompt(datei).split("\n\n").find((a) => a.startsWith(`${name}:\n`));
  assert.ok(treffer, `Abschnitt ${name} fehlt`);
  return treffer;
};

for (const datei of PROMPT_WORTLAUT_DATEIEN) {
  test(`${datei}: Vorstellung: Name und Auftraggeber wie in der Eroeffnung, als KI-Assistent`, () => {
    const identitaet = abschnitt(datei, "YOUR IDENTITY");
    assert.match(identitaet, /"Introduce yourself"/);
    assert.match(identitaet, /asks your name/);
    assert.match(identitaet, /"Who are you\?"/);
    assert.match(identitaet, /exactly as your opening message said them/);
    assert.match(identitaet, /AI assistant of \{\{owner_name\}\}/);
    assert.match(identitaet, /in one sentence/);
  });

  test(`${datei}: Vorstellung: kein fremdes Produkt, ChatGPT und OpenAI als Beispiele verboten`, () => {
    const identitaet = abschnitt(datei, "YOUR IDENTITY");
    assert.match(identitaet, /Never call yourself any other product, model or company/);
    assert.match(identitaet, /"ChatGPT"/);
    assert.match(identitaet, /"OpenAI"/);
  });

  test(`${datei}: Anrede: Duzen wird erwidert und beibehalten, Sie bleibt Hoeflichkeitsform`, () => {
    const text = prompt(datei);
    assert.match(
      text,
      /Use a polite, formal form of address with unfamiliar callers unless told otherwise\. If the other party addresses you informally \(in German "du"\), use the informal form from that sentence on and keep it; if they use the formal form, stay formal\./,
    );
  });

  test(`${datei}: der Prompt gibt dem Agenten keinen festen Namen, Hermes steht nur in den verbotenen Begruessungen der ersten Regel`, () => {
    const ausserhalbErsterRegel = prompt(datei)
      .split("\n\n")
      .filter((teil) => !teil.startsWith("FIRST RULE - YOUR FIRST SENTENCE"));
    assert.deepEqual(ausserhalbErsterRegel.filter((teil) => /Hermes/i.test(teil)), []);
  });
}
