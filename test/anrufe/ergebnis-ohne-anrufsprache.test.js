import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { LOCALES } from "../../src/i18n/locales.ts";
import { makeJsonMessage, text } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { ausgelieferteWidgets } from "../gemeinsam/hilfe-7235-widgets.js";
import { ergebniszeileDerKarte } from "../helpers/anrufkarte-ergebniszeile.js";
import { sprachcodeNachVorgabe, textDerAnweisung } from "../helpers/sprachcode-der-anweisung.js";
import { mcpPost, readToolResult, seedCall, seedState, toolCall, seedLaufenderAnruf } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const TENANT = seedCall().tenantId;
const ANRUF = "call_7892_ohne_sprache";
const ANGENOMMEN_UM = "2026-01-01T00:00:00.000Z";
const LEERE_SPRACHANGABE = "";
const ZUSAMMENFASSUNG = "Kurz.";

const NUR_MAILBOX_DEUTSCH = "Nur eine Mailbox";

const AUF_BAND = [
  { role: "agent", text: "Guten Tag, ich rufe wegen eines Termins an.", at: ANGENOMMEN_UM },
  { role: "caller", text: "Sie sind mit der Mailbox verbunden.", at: ANGENOMMEN_UM },
];

const AUFTRAGGEBER = "Jonas Beispiel";
const RUECKFALL_SPRACHE = "en";
const ENGLISCHE_VORGABE = LOCALES.en.summarySystem(AUFTRAGGEBER);

let modell;
let gespraeche;
let srv;
let anruf;
const modellAnfragen = [];

before(async (t) => {
  modell = await starteAnbieterServer(({ body, res }) => {
    modellAnfragen.push(body);
    const antwort = JSON.stringify({ summary: ZUSAMMENFASSUNG, actionItems: [], reached: "mailbox" });
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(makeJsonMessage("msg_7892")([text(antwort)])));
  });
  const laufend = mitGespraech(seedLaufenderAnruf({
    id: ANRUF,
    tenantId: TENANT,
    goal: "Termin vereinbaren.",
    direction: "outbound",
    language: LEERE_SPRACHANGABE,
    from: "+4915187654321",
    to: "+4915112345678",
    transcript: AUF_BAND,
  }));
  gespraeche = await starteFertigeGespraeche([laufend]);
  srv = await starteHermesAufPglite({
    env: {
      ...gespraeche.env,
      WORLD_DEFAULT_LANGUAGE_ENABLED: "false",
      ANTHROPIC_BASE_URL: modell.url,
      ANTHROPIC_API_KEY: "test-7892-key",
    },
    seed: seedState({
      tenants: [{ id: TENANT, status: "active", ownerName: AUFTRAGGEBER }],
      settings: { allowSummaries: true },
      calls: [laufend],
    }),
  });
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${ANRUF}`, {
    method: "POST",
    body: new URLSearchParams({ CallStatus: "completed" }),
  });
  assert.equal(antwort.status, HTTP_OK);
  anruf = await srv.warteBis(t, async () => {
    const stand = await srv.leseSpeicher();
    const gespeichert = stand.calls.find((c) => c.id === ANRUF);
    return gespeichert?.summary ? gespeichert : null;
  });
}, { timeout: ZEITGRENZE_MS });

after(async () => {
  await srv?.stop();
  await modell?.close();
  await gespraeche?.close();
});

const WIDGETS = await ausgelieferteWidgets();

test("Anruf ohne Sprachangabe bei Standardsprache Deutsch: die Zusammenfassung bleibt ohne angehaengten Satz, die Karte in de sagt auf Deutsch, dass nur eine Mailbox erreicht wurde", async () => {
  assert.equal(anruf.language, LEERE_SPRACHANGABE, "der Anruf ist mit leerer Sprachangabe gespeichert");
  assert.equal(anruf.summary, ZUSAMMENFASSUNG, `die gespeicherte Zusammenfassung traegt keinen angehaengten Satz: ${anruf.summary}`);
  const ergebnis = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("get_call_result", { call_id: ANRUF, language: "de" })));
  assert.equal(ergebnis.structuredContent.reached, "mailbox");
  const karte = ergebniszeileDerKarte(WIDGETS.call, { meta: ergebnis._meta, ergebnis: ergebnis.structuredContent });
  assert.equal(karte.text, ZUSAMMENFASSUNG);
  assert.equal(karte.erreicht, NUR_MAILBOX_DEUTSCH);
});

test("Anruf ohne Sprachangabe: die Zusammenfassung wird auf Englisch angefordert, auch bei WORLD_DEFAULT_LANGUAGE_ENABLED=false", () => {
  const anweisungen = modellAnfragen.map((anfrage) => JSON.parse(anfrage).system).filter((system) => textDerAnweisung(system).startsWith(ENGLISCHE_VORGABE));
  assert.equal(anweisungen.length, 1, `genau eine Anfrage mit der englischen Vorgabe fuer die Zusammenfassung, insgesamt ${modellAnfragen.length} Anfragen`);
  assert.equal(sprachcodeNachVorgabe(anweisungen[0], ENGLISCHE_VORGABE), RUECKFALL_SPRACHE, "in dieser Sprache wird die Zusammenfassung eines Anrufs ohne Sprache angefordert");
});
