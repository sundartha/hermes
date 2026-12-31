import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { mcpPost, readToolResult, seedState, startIdp, toolCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { stdioSnapshot } from "../mcp-draht-pfade.js";
import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { initInhaltAufTestdatenbank } from "./init-inhalt-testdatenbank.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

const PEER = "+4915112340094";
const WOHLGEFORMT = [
  { language: "es", karte: "es" },
  { language: "pt-br", karte: "pt" },
  { language: "el", karte: "el" },
  { language: "ja", karte: "ja" },
];
const ABGELEHNT = [
  { name: "ohne language" },
  { name: "mit missgeformter language de_DE", language: "de_DE" },
  { name: "mit leerer language", language: "" },
];
const WEITERE_FAELLE = 1;

const mandanten = vorspannMandanten({
  kennung: "widget_sprache",
  anzahl: WOHLGEFORMT.length + ABGELEHNT.length + WEITERE_FAELLE,
  angaben: { ownerName: "Kunde" },
});
const subjectVon = (mandantId) => `sub-${mandantId}`;

let idp;
let srv;

before(async () => {
  idp = await startIdp();
  const { tenants, ...saat } = mandanten.saat;
  srv = await starteHermesAufTestdatenbank({
    env: {
      MCP_AUTH: "oauth",
      OAUTH_ISSUER_URL: idp.issuer,
      MULTI_TENANT: "true",
      MCP_UI_ENABLED: "true",
      ELEVENLABS_OUTBOUND_ENABLED: "true",
      ...mandanten.env,
    },
    seed: seedState({ ...saat, tenants: tenants.map((mandant) => ({ ...mandant, idpSubject: subjectVon(mandant.id) })) }),
  });
});

after(async () => {
  await srv?.stop();
  await idp?.close();
});

const werkzeugVon = (kunde) => async (name, args) =>
  readToolResult(await mcpPost(`${srv.localUrl}/mcp`, await idp.sign({ sub: subjectVon(kunde.id) }), toolCall(name, args)));

const placeCall = (kunde, zusatz) =>
  werkzeugVon(kunde)("place_call", { to: PEER, objective: "Termin vereinbaren", opening_sentence: satzAusAuftrag("Termin vereinbaren"), ...zusatz });

async function anrufen(kunde, zusatz) {
  const ergebnis = await placeCall(kunde, zusatz);
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  return ergebnis;
}

const anrufeVon = async (kunde) => (await srv.leseSpeicher()).calls.filter(({ tenantId }) => tenantId === kunde.id);

const wahlenVon = (kunde) => srv.vorspannAttrappe.waehlaufrufe.filter(({ from }) => from === kunde.e164);

for (const { name, ...zusatz } of ABGELEHNT)
  test(`place_call ${name} lehnt das Werkzeug ab: kein Anruf, keine Wahl`, async () => {
    const kunde = mandanten.naechster();
    const ergebnis = await placeCall(kunde, zusatz);
    assert.equal(ergebnis.isError, true, `muss abgelehnt werden: ${JSON.stringify(ergebnis)}`);
    assert.equal((await anrufeVon(kunde)).length, 0, "kein Anruf angelegt");
    assert.equal(wahlenVon(kunde).length, 0, "keine Wahl beim Anbieter");
  });

for (const { language, karte } of WOHLGEFORMT)
  test(`place_call mit ${language} wird angenommen, der Anruf traegt ${language}, und die Anrufkarte erscheint auf ${karte}`, async () => {
    const kunde = mandanten.naechster();
    const ergebnis = await anrufen(kunde, { language });
    assert.equal(ergebnis._meta["hermes/locale"], karte, "die Anrufkarte erscheint in der Sprache des Anrufs");
    assert.deepEqual((await anrufeVon(kunde)).map((anruf) => anruf.language), [language]);
    assert.equal(wahlenVon(kunde).length, 1, "der Angerufene wird genau einmal gewaehlt");
  });

test("place_call: language steht in required, die Beschreibung nennt die Sprache, in der der Nutzer im Gespraech schreibt, ohne Standard", async () => {
  const { tools } = await stdioSnapshot({});
  const { inputSchema } = tools.find((werkzeug) => werkzeug.name === "place_call");
  assert.ok(inputSchema.required.includes("language"), `language muss Pflicht sein: ${JSON.stringify(inputSchema.required)}`);
  const beschreibung = inputSchema.properties.language.description;
  assert.match(beschreibung, /\buser\b/i, "die Beschreibung nennt den Nutzer");
  assert.match(beschreibung, /conversation/i, "die Beschreibung nennt das Gespraech");
  assert.doesNotMatch(beschreibung, /default de/i, "kein Standard de mehr");
});

test("gibt der Kunde de an, startet das Gespraech beim Anbieter auf de", async () => {
  const platziert = await anrufen(mandanten.naechster(), { language: "de" });
  const inhalt = await initInhaltAufTestdatenbank(srv, { callId: platziert.structuredContent.call_id });
  assert.equal(inhalt.conversation_config_override.agent.language, "de");
});
