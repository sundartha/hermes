import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { makeJsonMessage, toolUse } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { ausgelieferteWidgets } from "../gemeinsam/hilfe-7235-widgets.js";
import { anrufkarte } from "../helpers/anrufkarte-ergebniszeile.js";
import { uebersetzungNachSchema } from "../helpers/uebersetzung-nach-schema.js";
import { mcpPost, readToolResult, seedCall, seedState, toolCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { ergebnisFelder } from "./ergebnis-ueber-werkzeuge.js";

const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const HTTP_OK = 200;
const HTTP_FEHLER = 500;
const PAUSE_DER_SCHUTZSCHALTUNG_MS = 30_000;
const REST_BIS_ZEHN_MINUTEN_MS = 570_000;
const KARTENNUMMER = "4111 1111 1111 1111";
const ZIELSPRACHE = /BCP-47 code "([^"]+)"/;
const KARTE = (await ausgelieferteWidgets()).call;

const ZUSAMMENFASSUNG = "The dental office moved the appointment to Thursday.";
const ZUSAGE = "The office will hold the slot at ten.";
const SCHRITT_KUNDE = "Confirm the new appointment.";
const SCHRITT_PRAXIS = "Send a reminder by email.";
const VIER_TEXTE = [ZUSAMMENFASSUNG, ZUSAGE, SCHRITT_KUNDE, SCHRITT_PRAXIS];

const DEUTSCH = Object.freeze({
  [ZUSAMMENFASSUNG]: "Die Zahnarztpraxis hat den Termin auf Donnerstag verlegt.",
  [ZUSAGE]: "Die Praxis hält den Platz um zehn Uhr frei.",
  [SCHRITT_KUNDE]: "Den neuen Termin bestätigen.",
  [SCHRITT_PRAXIS]: "Eine Erinnerung per E-Mail schicken.",
});

const ERGEBNIS_ENGLISCH = Object.freeze({
  result_summary: "The dental office moved the appointment to Thursday.",
  result_pending: false,
  reached: "person",
  counterparty_answer: { kind: "agreed", text: "The office will hold the slot at ten." },
  next_steps: [
    { who: "customer", what: "Confirm the new appointment.", until: "2026-12-28" },
    { who: "counterparty", what: "Send a reminder by email.", until: null },
  ],
  no_next_steps: false,
});

const ERGEBNIS_DEUTSCH = Object.freeze({
  result_summary: "Die Zahnarztpraxis hat den Termin auf Donnerstag verlegt.",
  result_pending: false,
  reached: "person",
  counterparty_answer: { kind: "agreed", text: "Die Praxis hält den Platz um zehn Uhr frei." },
  next_steps: [
    { who: "customer", what: "Den neuen Termin bestätigen.", until: "2026-12-28" },
    { who: "counterparty", what: "Eine Erinnerung per E-Mail schicken.", until: null },
  ],
  no_next_steps: false,
});

const eingehenderAnruf = (id, { zusage = ZUSAGE, schritt = SCHRITT_KUNDE } = {}) =>
  seedCall({
    id,
    direction: "inbound",
    language: "en",
    status: "completed",
    startedAt: "2026-12-24T09:00:00.000Z",
    answeredAt: "2026-12-24T09:00:00.000Z",
    endedAt: "2026-12-24T09:05:00.000Z",
    summary: ZUSAMMENFASSUNG,
    result: {
      reached: "person",
      counterpartyAnswer: { kind: "agreed", text: zusage },
      nextSteps: [
        { who: "customer", what: schritt, until: "2026-12-28" },
        { who: "counterparty", what: SCHRITT_PRAXIS, until: null },
      ],
    },
  });

function angefragteTexte({ messages: [{ content }] }) {
  return JSON.parse(typeof content === "string" ? content : content.map(({ text }) => text).join(""));
}

const systemtext = ({ system }) => (typeof system === "string" ? system : system.map(({ text }) => text).join("\n"));
const unveraendert = (texte) => texte;

async function starteUebersetzer() {
  const lage = { ergebnisseScheitern: false, verforme: unveraendert, woerterbuch: DEUTSCH, gehalten: null };
  const server = await starteAnbieterServer(({ body, res, vermerke }) => {
    const anfrage = JSON.parse(body);
    const texte = angefragteTexte(anfrage);
    const istErgebnis = texte.includes(ZUSAMMENFASSUNG);
    const antworte = () => {
      const scheitert = istErgebnis && lage.ergebnisseScheitern;
      res.writeHead(scheitert ? HTTP_FEHLER : HTTP_OK, { "content-type": "application/json" });
      if (scheitert) return res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "kaputt" } }));
      const [, sprache] = ZIELSPRACHE.exec(systemtext(anfrage));
      const uebersetzt = uebersetzungNachSchema(anfrage, texte, (text) => lage.woerterbuch[text] ?? `«${sprache}» ${text}`);
      const antwort = toolUse(anfrage.tool_choice.name, { texte: Array.isArray(uebersetzt) ? lage.verforme(uebersetzt) : uebersetzt });
      return res.end(JSON.stringify(makeJsonMessage("msg_uebersetzung")([antwort])));
    };
    if (istErgebnis && lage.gehalten) lage.gehalten.push(antworte);
    else antworte();
    vermerke({ texte, istErgebnis, body });
  });
  return Object.assign(server, {
    lage,
    ergebnisAnfragen: () => server.anfragen.filter(({ istErgebnis }) => istErgebnis),
    freigeben() {
      const wartend = lage.gehalten ?? [];
      lage.gehalten = null;
      for (const antworte of wartend) antworte();
    },
  });
}

const starteHermes = (modell, anrufe, env = {}) =>
  starteHermesAufPglite({
    env: { ANTHROPIC_BASE_URL: modell.url, ANTHROPIC_API_KEY: "test-ganzes-ergebnis", LLM_BREAKER_THRESHOLD: "1000", RETENTION_DAYS: "3650", MCP_UI_ENABLED: "true", ...env },
    seed: seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel" }], calls: anrufe }),
  });

async function werkzeug(srv, name, argumente) {
  const antwort = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall(name, argumente)));
  assert.notEqual(antwort.isError, true, `${name}: ${JSON.stringify(antwort)}`);
  return antwort;
}

const abruf = (srv, callId, language = "de") => werkzeug(srv, "get_call_result", { call_id: callId, language });
const ergebnisVon = async (srv, callId) => ergebnisFelder("get_call_result", (await abruf(srv, callId)).structuredContent);

const UNBRAUCHBAR = [
  { fall: "einen Text zu wenig", id: "call_einer_fehlt", verforme: (texte) => texte.slice(0, -1) },
  { fall: "einen Text zu viel", id: "call_einer_zu_viel", verforme: (texte) => [...texte, "Noch ein Satz."] },
  { fall: "einen leeren Text", id: "call_einer_leer", verforme: (texte) => [...texte.slice(0, -1), " "] },
  { fall: "einen Text mit 4001 Zeichen", id: "call_einer_zu_lang", verforme: (texte) => [...texte.slice(0, -1), "x".repeat(4001)] },
];

let modell;
const lage = { srv: null };

before(async () => {
  modell = await starteUebersetzer();
  lage.srv = await starteHermes(modell, [
    ...["call_deutsch", "call_karte", "call_neustart", "call_alte_ablage", "call_lange_zusage"].map((id) => eingehenderAnruf(id)),
    ...UNBRAUCHBAR.map(({ id }) => eingehenderAnruf(id)),
    eingehenderAnruf("call_kartennummer", { zusage: `They charge card ${KARTENNUMMER}.`, schritt: `Check card ${KARTENNUMMER}.` }),
  ]);
}, START);

after(async () => {
  await lage.srv?.stop();
  await modell?.close();
});

test("Fragt der Assistent auf Deutsch nach einem englisch gespeicherten Anruf, liefert get_call_result Zusammenfassung, Zusage und beide nächsten Schritte auf Deutsch", GRENZE, async () => {
  const { structuredContent, content } = await abruf(lage.srv, "call_deutsch");
  assert.deepEqual(ergebnisFelder("structuredContent", structuredContent), ERGEBNIS_DEUTSCH);
  assert.deepEqual(ergebnisFelder("Text", JSON.parse(content[0].text)), ERGEBNIS_DEUTSCH);
});

test("Die Anrufkarte zeigt auf Deutsch die übersetzte Zusammenfassung und die übersetzten nächsten Schritte", GRENZE, async () => {
  const { structuredContent, _meta } = await abruf(lage.srv, "call_karte");
  const karte = anrufkarte(KARTE);
  karte.melde({ _meta, structuredContent: { ...structuredContent, call_id: "anruf_karte" } });
  assert.equal(karte.ergebniszeile(), "Die Zahnarztpraxis hat den Termin auf Donnerstag verlegt.");
  assert.match(karte.text("[data-next-steps]"), /^Den neuen Termin bestätigen\..*Eine Erinnerung per E-Mail schicken\./s);
});

test("Ein übersetztes Ergebnis kommt beim zweiten Abruf und nach einem Neustart wieder, das Modell übersetzt es nur einmal", GRENZE, async () => {
  const vorher = modell.ergebnisAnfragen().length;
  assert.deepEqual(await ergebnisVon(lage.srv, "call_neustart"), ERGEBNIS_DEUTSCH);
  assert.deepEqual(await ergebnisVon(lage.srv, "call_neustart"), ERGEBNIS_DEUTSCH);
  lage.srv = await lage.srv.neustart();
  assert.deepEqual(await ergebnisVon(lage.srv, "call_neustart"), ERGEBNIS_DEUTSCH);
  assert.equal(modell.ergebnisAnfragen().length - vorher, 1, "Anfragen an das Modell");
});

for (const { fall, id, verforme } of UNBRAUCHBAR)
  test(`Liefert das Modell ${fall}, kommt das ganze Ergebnis in der gespeicherten Sprache, nie gemischt`, GRENZE, async (t) => {
    modell.lage.verforme = verforme;
    t.after(() => {
      modell.lage.verforme = unveraendert;
    });
    const ergebnis = await ergebnisVon(lage.srv, id);
    assert.deepEqual(modell.ergebnisAnfragen().at(-1).texte, VIER_TEXTE, "Vorbedingung: das Modell sollte alle vier Texte übersetzen");
    assert.deepEqual(ergebnis, ERGEBNIS_ENGLISCH);
  });

test("Gibt es zu einem Anruf nur eine früher gespeicherte Übersetzung der Zusammenfassung, kommt trotzdem das ganze Ergebnis auf Deutsch", GRENZE, async () => {
  await lage.srv.sql("INSERT INTO zusammenfassung_uebersetzt (call_id, tenant_id, sprache, text) VALUES ($1, $2, 'de', $3)", [
    "call_alte_ablage",
    BOOTSTRAP_TENANT_ID,
    "Termin verlegt.",
  ]);
  assert.deepEqual(await ergebnisVon(lage.srv, "call_alte_ablage"), ERGEBNIS_DEUTSCH);
});

test("Eine Zusage, die übersetzt 260 Zeichen lang ist, kommt ungekürzt an", GRENZE, async (t) => {
  const langeZusage = `Die Praxis ${"hält frei ".repeat(24)}bis zehn.`;
  assert.equal(langeZusage.length, 260, "Vorbedingung: Länge der Übersetzung");
  modell.lage.woerterbuch = { ...DEUTSCH, [ZUSAGE]: langeZusage };
  t.after(() => {
    modell.lage.woerterbuch = DEUTSCH;
  });
  const { counterparty_answer: antwort } = await ergebnisVon(lage.srv, "call_lange_zusage");
  assert.deepEqual(antwort, { kind: "agreed", text: langeZusage });
});

test("Eine Kartennummer in der Zusage oder in einem Schritt geht nur maskiert an das Übersetzungsmodell", GRENZE, async () => {
  const { counterparty_answer: antwort, next_steps: schritte } = await ergebnisVon(lage.srv, "call_kartennummer");
  assert.equal(antwort.text, "«de» They charge card ****1111.");
  assert.equal(schritte[0].what, "«de» Check card ****1111.");
  assert.deepEqual(modell.anfragen.filter(({ body }) => body.includes(KARTENNUMMER)), [], "Anfragen mit der ganzen Kartennummer");
});

const ANTWORTDAUER_MS = 12_000;
const SDK_UHR_MELDUNG = "[test-sdk-uhr] vorgestellt";
const SDK_UHR = `
const echt = globalThis.setTimeout;
const fristen = [];
const gestellt = (fertig, ms, ...rest) => {
  if (new Error().stack.includes("@anthropic-ai/sdk")) fristen.push({ fertig, ms });
  return echt(fertig, ms, ...rest);
};
globalThis.setTimeout = Object.defineProperties(gestellt, Object.getOwnPropertyDescriptors(echt));
process.on("SIGUSR2", () => {
  for (const { fertig, ms } of fristen) if (ms <= ${ANTWORTDAUER_MS}) fertig();
  process.stdout.write("${SDK_UHR_MELDUNG} fristen=" + fristen.length + "\\n");
});`;

async function mitEigenemHermes(t, anrufe, env) {
  const eigenesModell = await starteUebersetzer();
  t.after(() => eigenesModell.close());
  const srv = await starteHermes(eigenesModell, anrufe, env);
  t.after(() => srv.stop());
  return { eigenesModell, srv };
}

test("Braucht das Modell für ein großes Ergebnis 12 Sekunden, kommt es trotzdem übersetzt", START, async (t) => {
  const { eigenesModell, srv } = await mitEigenemHermes(t, [eingehenderAnruf("call_langsam")], {
    NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(SDK_UHR)}`,
  });
  await werkzeug(srv, "get_call_status", { call_id: "call_langsam", language: "de" });
  eigenesModell.lage.gehalten = [];
  t.after(() => eigenesModell.freigeben());
  const ergebnis = ergebnisVon(srv, "call_langsam");
  await srv.warteBis(t, () => eigenesModell.ergebnisAnfragen().length > 0, [eigenesModell.ereignisse]);
  srv.child.kill("SIGUSR2");
  await srv.warteBis(t, () => srv.stdout.includes(SDK_UHR_MELDUNG));
  assert.doesNotMatch(srv.stdout, /\[test-sdk-uhr\] vorgestellt fristen=0/, "Vorbedingung: die Frist der Modellanfrage läuft über die gestellte Uhr");
  eigenesModell.freigeben();
  assert.deepEqual(await ergebnis, ERGEBNIS_DEUTSCH);
});

const EIN_FEHLER_OEFFNET = Object.freeze({ LLM_BREAKER_THRESHOLD: "1", LLM_BREAKER_COOLDOWN_MS: String(PAUSE_DER_SCHUTZSCHALTUNG_MS) });

test("Scheitern Übersetzungen von Ergebnissen, bekommt ein Anruf in einer neuen Sprache seine festen Beschriftungen trotzdem", START, async (t) => {
  const { eigenesModell, srv } = await mitEigenemHermes(t, [eingehenderAnruf("call_gescheitert")], EIN_FEHLER_OEFFNET);
  await werkzeug(srv, "get_call_status", { call_id: "call_gescheitert", language: "de" });
  eigenesModell.lage.ergebnisseScheitern = true;
  assert.deepEqual(await ergebnisVon(srv, "call_gescheitert"), ERGEBNIS_ENGLISCH, "Vorbedingung: die Übersetzung des Ergebnisses scheitert");
  const { _meta } = await werkzeug(srv, "get_call_status", { call_id: "call_gescheitert", language: "pt" });
  assert.equal(_meta["hermes/labels"]?.["Recent calls"], "«pt» Recent calls");
});

test("Nach der Pause der Schutzschaltung kommt ein noch nie angefragter Anruf übersetzt, der wirklich gescheiterte erst nach 10 Minuten", START, async (t) => {
  const { eigenesModell, srv } = await mitEigenemHermes(t, [eingehenderAnruf("call_gescheitert"), eingehenderAnruf("call_nie_angefragt")], EIN_FEHLER_OEFFNET);
  await werkzeug(srv, "get_call_status", { call_id: "call_gescheitert", language: "de" });
  await srv.uhr.anhalten();
  eigenesModell.lage.ergebnisseScheitern = true;
  assert.deepEqual(await ergebnisVon(srv, "call_gescheitert"), ERGEBNIS_ENGLISCH, "das Modell scheitert");
  eigenesModell.lage.ergebnisseScheitern = false;
  assert.deepEqual(await ergebnisVon(srv, "call_nie_angefragt"), ERGEBNIS_ENGLISCH, "die Schutzschaltung ist offen");

  await srv.uhr.vorstellen(PAUSE_DER_SCHUTZSCHALTUNG_MS);
  assert.deepEqual(await ergebnisVon(srv, "call_nie_angefragt"), ERGEBNIS_DEUTSCH, "nie angefragt, nach 30 Sekunden");
  assert.deepEqual(await ergebnisVon(srv, "call_gescheitert"), ERGEBNIS_ENGLISCH, "gescheitert, nach 30 Sekunden");

  await srv.uhr.vorstellen(REST_BIS_ZEHN_MINUTEN_MS);
  assert.deepEqual(await ergebnisVon(srv, "call_gescheitert"), ERGEBNIS_DEUTSCH, "gescheitert, nach 10 Minuten");
});
