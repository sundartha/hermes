import assert from "node:assert/strict";
import test from "node:test";

import Anthropic from "@anthropic-ai/sdk";

import { ANTHROPIC_SCHLUESSEL_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteErsatz } from "./ersatz-starten.js";

const ZEITGRENZE_MS = 60_000;
const MODELL = "claude-haiku-4-5";
const HOECHSTENS_TOKENS = 256;
const UEBERSETZUNG_WERKZEUG = "texte_uebersetzt";
const BRIEFING_WERKZEUG = "hintergrund";
const WEBSUCHEN_HOECHSTENS = 3;
const WEBSUCHE_WERKZEUG = Object.freeze({ type: "web_search_20250305", name: "web_search", max_uses: WEBSUCHEN_HOECHSTENS });
const LETZTES_WERKZEUG = "ergebnis_melden";
const NACHRICHTEN_PFAD = "/v1/messages";
const HTTP_NICHT_UMGESETZT = 501;
const ZU_UEBERSETZEN = Object.freeze(["Call ended", "Calls this month: {n}"]);
const ZUSAMMENFASSUNG_ANWEISUNG =
  'Du fasst ein Telefonat zusammen. Antworte NUR mit validem JSON: {"summary": "2-3 Saetze auf Deutsch", "actionItems": ["..."]}.';
const NUTZERFRAGE = Object.freeze([{ role: "user", content: "Bitte fasse den Auftrag in einem Satz." }]);

const UEBERSETZUNG_SCHEMA = Object.freeze({
  type: "object",
  properties: { texte: { type: "object", additionalProperties: { type: "string" } } },
  required: ["texte"],
});

const PAARE_SCHEMA = Object.freeze({
  type: "object",
  properties: {
    texte: {
      type: "array",
      items: { type: "object", properties: { original: { type: "string" }, translation: { type: "string" } }, required: ["original", "translation"] },
    },
  },
  required: ["texte"],
});

const BRIEFING_SCHEMA = Object.freeze({
  type: "object",
  properties: { ziel: { type: "string" }, fragen: { type: "array", items: { type: "string" } }, hinweis: { type: "string" } },
  required: ["ziel", "fragen"],
});

function anthropicGegen(ersatz) {
  return new Anthropic({ apiKey: ANTHROPIC_SCHLUESSEL_BEISPIEL, baseURL: ersatz.url, maxRetries: 0 });
}

function textVon(nachricht) {
  const textbloecke = nachricht.content.filter((block) => block.type === "text");
  return textbloecke.map((block) => block.text).join("");
}

const nichtLeer = (text) => typeof text === "string" && text.trim().length > 0;

function alsJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function erzwungenesWerkzeug(t, { name, schema, nachricht }) {
  const client = anthropicGegen(await starteErsatz(t));
  const antwort = await client.messages.create({
    model: MODELL,
    max_tokens: HOECHSTENS_TOKENS,
    messages: [{ role: "user", content: nachricht }],
    tools: [{ name, description: "Gibt das Ergebnis zurueck.", input_schema: schema }],
    tool_choice: { type: "tool", name },
  });
  const aufruf = antwort.content.find((block) => block.type === "tool_use");
  assert.ok(aufruf, `mit tool_choice auf ${name} enthaelt die Antwort einen Block tool_use, bekam ${JSON.stringify(antwort.content)}`);
  return aufruf;
}

test("ERSATZ-ANTHROPIC-1: POST /v1/messages ohne stream liefert eine Nachricht mit Text und Verbrauch, die messages.create liest", { timeout: ZEITGRENZE_MS }, async (t) => {
  const client = anthropicGegen(await starteErsatz(t));
  const antwort = await client.messages.create({ model: MODELL, max_tokens: HOECHSTENS_TOKENS, messages: NUTZERFRAGE });
  assert.equal(antwort.type, "message", "die Antwort ist vom Typ message");
  assert.equal(antwort.role, "assistant");
  assert.equal(antwort.content[0]?.type, "text", "der erste Block ist ein Textblock");
  const [ersterBlock] = antwort.content;
  assert.ok(nichtLeer(ersterBlock.text), "der Textblock ist nicht leer");
  assert.equal(typeof antwort.usage.input_tokens, "number", "usage.input_tokens ist eine Zahl");
  assert.equal(typeof antwort.usage.output_tokens, "number", "usage.output_tokens ist eine Zahl");
});

test("ERSATZ-ANTHROPIC-2: mit stream true liefert POST /v1/messages text/event-stream", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const antwort = await ersatz.hole("/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": ANTHROPIC_SCHLUESSEL_BEISPIEL, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: MODELL, max_tokens: HOECHSTENS_TOKENS, messages: NUTZERFRAGE, stream: true }),
  });
  await antwort.arrayBuffer();
  assert.equal(antwort.status, 200, "der gestreamte Aufruf antwortet 200");
  assert.match(antwort.headers.get("content-type") ?? "", /^text\/event-stream/, "der gestreamte Aufruf antwortet als text/event-stream");
});

test("ERSATZ-ANTHROPIC-3: messages.stream(...).finalMessage() setzt den Strom zu einer Nachricht mit nicht leerem Text zusammen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const client = anthropicGegen(await starteErsatz(t));
  const nachricht = await client.messages.stream({ model: MODELL, max_tokens: HOECHSTENS_TOKENS, messages: NUTZERFRAGE }).finalMessage();
  assert.equal(nachricht.type, "message");
  assert.ok(nichtLeer(textVon(nachricht)), "die zusammengesetzte Nachricht hat nicht leeren Text");
});

test("ERSATZ-ANTHROPIC-4: mit tool_choice auf ein Werkzeug enthaelt die Antwort tool_use mit dem Namen dieses Werkzeugs und seinen Pflichtfeldern", { timeout: ZEITGRENZE_MS }, async (t) => {
  const aufruf = await erzwungenesWerkzeug(t, { name: BRIEFING_WERKZEUG, schema: BRIEFING_SCHEMA, nachricht: "Bereite den Anruf vor." });
  assert.equal(aufruf.name, BRIEFING_WERKZEUG, "der Block tool_use traegt den Namen des erzwungenen Werkzeugs");
  for (const feld of BRIEFING_SCHEMA.required) {
    assert.ok(feld in (aufruf.input ?? {}), `das Pflichtfeld ${feld} aus input_schema steht in input`);
  }
});

test("ERSATZ-ANTHROPIC-5: die Uebersetzung ueber das Werkzeug mit Feld texte bildet jeden Text der Liste auf sich selbst ab", { timeout: ZEITGRENZE_MS }, async (t) => {
  const aufruf = await erzwungenesWerkzeug(t, {
    name: UEBERSETZUNG_WERKZEUG,
    schema: UEBERSETZUNG_SCHEMA,
    nachricht: JSON.stringify(ZU_UEBERSETZEN),
  });
  assert.equal(aufruf.name, UEBERSETZUNG_WERKZEUG);
  const erwartet = Object.fromEntries(ZU_UEBERSETZEN.map((text) => [text, text]));
  assert.deepEqual(aufruf.input?.texte, erwartet, "texte bildet jeden Text der Nutzernachricht auf sich selbst ab");
});

test("Verlangt das Schema des Übersetzungswerkzeugs eine Liste von Paaren, gibt der Ersatz zu jedem angefragten Text ein Paar aus Original und Übersetzung in derselben Reihenfolge zurück", { timeout: ZEITGRENZE_MS }, async (t) => {
  const aufruf = await erzwungenesWerkzeug(t, {
    name: UEBERSETZUNG_WERKZEUG,
    schema: PAARE_SCHEMA,
    nachricht: JSON.stringify(ZU_UEBERSETZEN),
  });
  assert.deepEqual(aufruf.input?.texte, [
    { original: "Call ended", translation: "Call ended" },
    { original: "Calls this month: {n}", translation: "Calls this month: {n}" },
  ]);
});

test("ERSATZ-ANTHROPIC-6: verlangt die Systemanweisung JSON mit summary, ist der Text gueltiges JSON mit nicht leerer summary", { timeout: ZEITGRENZE_MS }, async (t) => {
  const client = anthropicGegen(await starteErsatz(t));
  const antwort = await client.messages.create({
    model: MODELL,
    max_tokens: HOECHSTENS_TOKENS,
    system: ZUSAMMENFASSUNG_ANWEISUNG,
    messages: [{ role: "user", content: "Transkript:\nKI: Guten Tag.\nAnrufer: Donnerstag passt." }],
  });
  const text = textVon(antwort);
  const gelesen = alsJson(text);
  assert.ok(gelesen && typeof gelesen === "object", `der Text ist gueltiges JSON, bekam ${JSON.stringify(text)}`);
  assert.equal(typeof gelesen.summary, "string", "das JSON hat ein Feld summary mit Text");
  assert.ok(nichtLeer(gelesen.summary), "summary ist nicht leer");
});

const werkzeug = (name, schema = BRIEFING_SCHEMA) => ({ name, description: "Gibt das Ergebnis zurueck.", input_schema: schema });

async function beliebigesWerkzeug(t, werkzeuge) {
  const client = anthropicGegen(await starteErsatz(t));
  return client.messages.create({
    model: MODELL,
    max_tokens: HOECHSTENS_TOKENS,
    messages: [{ role: "user", content: "Bereite den Anruf vor." }],
    tools: werkzeuge,
    tool_choice: { type: "any" },
  });
}

for (const [fall, werkzeuge, erwartet] of [
  ["mit hintergrund und dem Websuche-Server-Werkzeug ohne input_schema waehlt es hintergrund", [werkzeug(BRIEFING_WERKZEUG), WEBSUCHE_WERKZEUG], BRIEFING_WERKZEUG],
  ["ohne hintergrund waehlt es das letzte Werkzeug in tools", [werkzeug(UEBERSETZUNG_WERKZEUG, UEBERSETZUNG_SCHEMA), werkzeug(LETZTES_WERKZEUG)], LETZTES_WERKZEUG],
]) {
  test(`ERSATZ-ANTHROPIC-7: tool_choice any ${fall}, als Block tool_use mit stop_reason tool_use`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const antwort = await beliebigesWerkzeug(t, werkzeuge);
    const aufruf = antwort.content.find((block) => block.type === "tool_use");
    assert.ok(aufruf, `mit tool_choice any enthaelt die Antwort einen Block tool_use, bekam ${JSON.stringify(antwort.content)}`);
    assert.equal(aufruf.name, erwartet, `tool_choice any waehlt ${erwartet}`);
    assert.equal(antwort.stop_reason, "tool_use", "die Antwort endet mit stop_reason tool_use");
  });
}

test("ERSATZ-ANTHROPIC-8: tool_choice any ohne tools antwortet 501 und wird unter unbekanntePfade gezaehlt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const antwort = await ersatz.hole(NACHRICHTEN_PFAD, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": ANTHROPIC_SCHLUESSEL_BEISPIEL, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: MODELL, max_tokens: HOECHSTENS_TOKENS, messages: NUTZERFRAGE, tool_choice: { type: "any" } }),
  });
  await antwort.arrayBuffer();
  assert.equal(antwort.status, HTTP_NICHT_UMGESETZT, "tool_choice any ohne tools antwortet 501");
  const eintrag = (await ersatz.status()).unbekanntePfade?.find((zeile) => zeile.methode === "POST" && zeile.pfad === NACHRICHTEN_PFAD);
  assert.deepEqual(eintrag, { methode: "POST", pfad: NACHRICHTEN_PFAD, anzahl: 1 }, "die Anfrage steht unter unbekanntePfade");
});
