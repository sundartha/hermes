import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const VORLAGE = "../../elevenlabs/agent_configs/outbound-agent.template.json";

const prompt = () => {
  const vorlage = JSON.parse(readFileSync(new URL(VORLAGE, import.meta.url), "utf8"));
  const agent = vorlage.agent.conversation_config.agent;
  return agent.prompt.prompt;
};

const abschnitt = (name) => {
  const treffer = prompt().split("\n\n").find((a) => a.startsWith(`${name}:\n`));
  assert.ok(treffer, `Abschnitt ${name} fehlt`);
  return treffer;
};

test("Vorstellung: Name und Auftraggeber wie in der Eroeffnung, als KI-Assistent", () => {
  const identitaet = abschnitt("YOUR IDENTITY");
  assert.match(identitaet, /"Introduce yourself"/);
  assert.match(identitaet, /asks your name/);
  assert.match(identitaet, /"Who are you\?"/);
  assert.match(identitaet, /exactly as your opening message said them/);
  assert.match(identitaet, /AI assistant of \{\{owner_name\}\}/);
  assert.match(identitaet, /in one sentence/);
});

test("Vorstellung: kein fremdes Produkt, ChatGPT und OpenAI als Beispiele verboten", () => {
  const identitaet = abschnitt("YOUR IDENTITY");
  assert.match(identitaet, /Never call yourself any other product, model or company/);
  assert.match(identitaet, /"ChatGPT"/);
  assert.match(identitaet, /"OpenAI"/);
});

test("Anrede: Duzen wird erwidert und beibehalten, Sie bleibt Hoeflichkeitsform", () => {
  const text = prompt();
  assert.match(
    text,
    /Use a polite, formal form of address with unfamiliar callers unless told otherwise\. If the other party addresses you informally \(in German "du"\), use the informal form from that sentence on and keep it; if they use the formal form, stay formal\./,
  );
});

test("Vorlage schreibt keinen festen Agentennamen aus", () => {
  assert.ok(!/Hermes/i.test(prompt()));
});
