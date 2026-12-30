import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { anthropicAttrappe, seedState } from "../helpers.js";
import { starteAnbieterServer } from "./anbieter-attrappe.mjs";
import { ANTHROPIC_SCHLUESSEL_BEISPIEL, LLM_SCHLUESSEL_ABGELEHNT } from "./erfundene-geheimnisse.js";
import { fehlerAntwort, starteOpenaiAnbieter, textAntwort, werkzeugAntwort } from "./openai-anbieter.js";
import { neueHermesDatenbank } from "../pg-helpers.js";
import { saeeBestand } from "./testdatenbank-bestand.js";
import { skriptLaufGegenTestdatenbank } from "./skript-lauf-pg.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const ANTWORT_NACH_EINER_MINUTE = fileURLToPath(new URL("antwort-nach-einer-minute.mjs", import.meta.url));
const MODELL = "deepseek-v4-pro";
const ZWEITES_MODELL = "claude-sonnet-5";
const EIN_MODELL = { LLM_MODEL: MODELL, PRECALL_BRIEFING_MODEL: MODELL };
const ZWEI_MODELLE = { LLM_MODEL: MODELL, PRECALL_BRIEFING_MODEL: ZWEITES_MODELL };
const NICHT_ERREICHBAR = "http://127.0.0.1:9";

const INHABER_MIT_NUMMER = seedState({
  numbers: [
    {
      id: "num_telnyx_only",
      e164: "+4915199999",
      tenantId: BOOTSTRAP_TENANT_ID,
      provider: "telnyx",
      status: "active",
      providerNumberId: null,
    },
  ],
  tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Test" }],
});

async function eingerichteteDatenbank() {
  const db = await neueHermesDatenbank();
  await saeeBestand(db, INHABER_MIT_NUMMER);
  return db;
}

async function runCheckSetup(db) {
  const { status, ausgabe } = await skriptLaufGegenTestdatenbank(db, ["scripts/check-setup.js"]);
  return { code: status, output: ausgabe };
}

test("npm run check crasht nicht mehr am toten config.ownerNumber (Proxy-Guard-Regression)", async () => {
  const { code, output } = await runCheckSetup(await neueHermesDatenbank());
  assert.doesNotMatch(output, /TypeError: config\.ownerNumber existiert nicht/);
  assert.doesNotMatch(output, /Node\.js v\d/);
  assert.match(output, /Ergebnis:/);
  assert.equal(code, 1);
});

test("npm run check meldet die aktive Owner-Nummer aus dem Store (C-P5: kein Provider-Filter mehr)", async () => {
  const { output } = await runCheckSetup(await eingerichteteDatenbank());
  assert.match(output, /Owner-Nummer \(Store\): \+4915199999/);
  assert.doesNotMatch(output, /Keine aktive Owner-Nummer im Store/);
});

async function checkMit(env) {
  const { status, ausgabe } = await skriptLaufGegenTestdatenbank(await eingerichteteDatenbank(), ["scripts/check-setup.js"], {
    PUBLIC_URL: NICHT_ERREICHBAR,
    ...env,
  });
  const zeilenMit = (zeichen) => ausgabe.split("\n").filter((zeile) => zeile.includes(zeichen));
  return { code: status, ausgabe, erfolge: zeilenMit("✓"), fehler: zeilenMit("✗") };
}

const mitWerkzeug = ({ tools, tool_choice: wahl }) =>
  wahl && wahl !== "auto" ? werkzeugAntwort(tools[0].function.name, {}) : textAntwort("Ich brauche kein Werkzeug.");

async function openaiAnbieter(t, antworte = mitWerkzeug, optionen = {}) {
  const anbieter = await starteOpenaiAnbieter(antworte, optionen);
  t.after(() => anbieter.close());
  return anbieter;
}

const gefragteModelle = ({ anfragen }) => anfragen.map(({ anfrage }) => anfrage.model).sort();

function assertNennt(zeilen, erwartet) {
  assert.ok(zeilen.some((zeile) => zeile.includes(erwartet)), `keine Zeile nennt ${erwartet}:\n${zeilen.join("\n")}`);
}

function assertEinFehler({ code, ausgabe, fehler }, erwartet) {
  assert.equal(fehler.length, 1, `genau ein Fehler erwartet:\n${ausgabe}`);
  assertNennt(fehler, erwartet);
  assert.match(ausgabe, /Ergebnis:/);
  assert.equal(code, 1);
}

test("npm run check meldet für beide eingestellten Modelle, dass der OpenAI-kompatible Anbieter antwortet, und verlangt keinen Claude-Schlüssel", async (t) => {
  const anbieter = await openaiAnbieter(t);
  const { code, ausgabe, erfolge, fehler } = await checkMit({ ...anbieter.env, ...ZWEI_MODELLE, ANTHROPIC_API_KEY: "" });
  assert.deepEqual(fehler, []);
  assert.deepEqual(gefragteModelle(anbieter), [ZWEITES_MODELL, MODELL]);
  assertNennt(erfolge, MODELL);
  assertNennt(erfolge, ZWEITES_MODELL);
  assert.equal(code, 0, ausgabe);
});

test("npm run check fragt ein doppelt eingestelltes Modell nur einmal und Anthropic gar nicht, auch wenn noch ein Claude-Schlüssel gesetzt ist", async (t) => {
  const anbieter = await openaiAnbieter(t);
  const vorher = anthropicAttrappe.anfragen();
  await checkMit({ ...anbieter.env, ...EIN_MODELL, ANTHROPIC_API_KEY: ANTHROPIC_SCHLUESSEL_BEISPIEL });
  assert.deepEqual(gefragteModelle(anbieter), [MODELL]);
  assert.equal(anthropicAttrappe.anfragen() - vorher, 0);
});

test("npm run check fragt nur das Modell aus LLM_MODEL, wenn PRECALL_BRIEFING_MODEL leer ist", async (t) => {
  const anbieter = await openaiAnbieter(t);
  const { code, ausgabe, fehler } = await checkMit({ ...anbieter.env, LLM_MODEL: MODELL, PRECALL_BRIEFING_MODEL: "" });
  assert.deepEqual(gefragteModelle(anbieter), [MODELL]);
  assert.deepEqual(fehler, []);
  assert.equal(code, 0, ausgabe);
});

test("npm run check meldet einen abgelehnten Schlüssel mit HTTP 401, ohne ihn zu zeigen", async (t) => {
  const anbieter = await openaiAnbieter(t);
  const ergebnis = await checkMit({ ...anbieter.env, ...EIN_MODELL, LLM_API_KEY: LLM_SCHLUESSEL_ABGELEHNT });
  assert.deepEqual(gefragteModelle(anbieter), [MODELL]);
  assertEinFehler(ergebnis, "HTTP 401");
  assert.equal(ergebnis.ausgabe.includes(LLM_SCHLUESSEL_ABGELEHNT), false, "der Schlüssel steht in der Ausgabe");
});

test("npm run check nennt das Modell, das das verlangte Werkzeug nicht benutzt, und bestätigt das andere", async (t) => {
  const anbieter = await openaiAnbieter(t, (anfrage) =>
    anfrage.model === MODELL ? mitWerkzeug(anfrage) : textAntwort("Ich antworte lieber mit Text."));
  const ergebnis = await checkMit({ ...anbieter.env, ...ZWEI_MODELLE });
  assertEinFehler(ergebnis, ZWEITES_MODELL);
  assertNennt(ergebnis.erfolge, MODELL);
});

for (const [antwort, antworte, optionen] of [
  ["ein anderes Werkzeug aufruft", () => werkzeugAntwort("anderes_werkzeug", {})],
  ["mit HTTP 200 nur einen Fehler schickt", mitWerkzeug, { alsKoerper: () => JSON.stringify(fehlerAntwort("Provider returned error")) }],
  ["einen Datenstrom statt JSON schickt", mitWerkzeug, { alsKoerper: (koerper) => `data: ${JSON.stringify(koerper)}\n\ndata: [DONE]\n\n` }],
]) {
  test(`npm run check meldet einen Fehler zum Modell, wenn der Anbieter ${antwort}`, async (t) => {
    const anbieter = await openaiAnbieter(t, antworte, optionen);
    assertEinFehler(await checkMit({ ...anbieter.env, ...EIN_MODELL }), MODELL);
  });
}

test("npm run check meldet einen Fehler, wenn der Anbieter erst nach einer Minute antwortet", async (t) => {
  const anbieter = await openaiAnbieter(t);
  const ergebnis = await checkMit({ ...anbieter.env, ...EIN_MODELL, NODE_OPTIONS: `--import ${ANTWORT_NACH_EINER_MINUTE}` });
  assert.deepEqual(gefragteModelle(anbieter), [MODELL]);
  assertEinFehler(ergebnis, MODELL);
});

test("npm run check fragt mit LLM_PROVIDER=anthropic beide Modelle unter ANTHROPIC_BASE_URL", async (t) => {
  const anthropic = await starteAnbieterServer(({ req, body, res, vermerke }) => {
    const { model, tools } = JSON.parse(body || "{}");
    vermerke({ weg: `${req.method} ${req.url}`, schluessel: req.headers["x-api-key"], model });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id: "msg_1",
      type: "message",
      role: "assistant",
      model,
      content: [{ type: "tool_use", id: "toolu_1", name: tools?.[0].name, input: {} }],
      stop_reason: "tool_use",
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 5 },
    }));
  });
  t.after(() => anthropic.close());
  const { code, ausgabe, erfolge } = await checkMit({
    LLM_PROVIDER: "anthropic",
    ANTHROPIC_BASE_URL: anthropic.url,
    ANTHROPIC_API_KEY: ANTHROPIC_SCHLUESSEL_BEISPIEL,
    LLM_MODEL: "claude-haiku-4-5",
    PRECALL_BRIEFING_MODEL: "claude-sonnet-5",
  });
  const nachModell = anthropic.anfragen.toSorted((links, rechts) => links.model.localeCompare(rechts.model));
  assert.deepEqual(nachModell, [
    { weg: "POST /v1/messages", schluessel: ANTHROPIC_SCHLUESSEL_BEISPIEL, model: "claude-haiku-4-5" },
    { weg: "POST /v1/messages", schluessel: ANTHROPIC_SCHLUESSEL_BEISPIEL, model: "claude-sonnet-5" },
  ]);
  assertNennt(erfolge, "claude-haiku-4-5");
  assertNennt(erfolge, "claude-sonnet-5");
  assert.equal(code, 0, ausgabe);
});

for (const [fehlt, anbieterwahl] of [
  ["LLM_API_KEY", "openai-kompatibel"],
  ["LLM_BASE_URL", "openai-kompatibel"],
  ["LLM_MODEL", "openai-kompatibel"],
  ["ANTHROPIC_API_KEY", "anthropic"],
]) {
  test(`npm run check nennt bei ${anbieterwahl} nur das fehlende ${fehlt} und schickt keine Anfrage`, async (t) => {
    const anbieter = await openaiAnbieter(t);
    const vorher = anthropicAttrappe.anfragen();
    const ergebnis = await checkMit({ ...anbieter.env, ...EIN_MODELL, LLM_PROVIDER: anbieterwahl, [fehlt]: "" });
    assertEinFehler(ergebnis, fehlt);
    assert.equal(anbieter.anfragen.length, 0);
    assert.equal(anthropicAttrappe.anfragen() - vorher, 0);
  });
}
