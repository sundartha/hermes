import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";

import { parse } from "yaml";

import { makeJsonMessage, text, toolUse } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { starteErfolgreicheAttrappe } from "../gemeinsam/vorspann-fahrzeug.js";
import { uebersetzungNachSchema } from "../helpers/uebersetzung-nach-schema.js";
import { TELNYX_TEST_SIGNATURE_HEADERS, placeCall, seedCall, seedLaufenderAnruf, seedState, seedWithTelnyxNumber } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE_MS = 240_000;
const HTTP_OK = 200;
const HAIKU_5_5 = "claude-haiku-5-5";
const ZIEL = "+4915112345678";
const ZIEL_MIT_VORBEREITUNG = "+4915112345679";
const GESPRAECH_VOM = "2020-01-01T00:00:00.000Z";

const KURZES_GESPRAECH = { id: "call_kurz", gesagt: "Donnerstag um zehn Uhr passt gut.", summary: "Termin am Donnerstag um zehn Uhr vereinbart.", tokens: 200 };
const LANGES_GESPRAECH = { id: "call_lang", gesagt: "Wir gehen alle Punkte der Reihe nach durch.", summary: "Alle Punkte der Liste sind besprochen und bestätigt.", tokens: 1950 };
const GESPRAECHE = [KURZES_GESPRAECH, LANGES_GESPRAECH];
const FERTIGER_ANRUF = { id: "call_fertig", summary: "Der Tisch für vier Personen ist reserviert." };
const AUF_SPANISCH = "La mesa para cuatro personas está reservada.";
const UEBERSETZUNG_TOKENS = 5200;
const HINTERGRUND = { summary: "Der Kunde möchte seinen Termin verschieben.", key_facts: ["Stammkunde seit 2020"] };
const VORBEREITUNG_TOKENS = 910;

function vollstaendigeAntwort(anfrage) {
  const werkzeug = anfrage.tool_choice?.name;
  if (werkzeug === "hintergrund") return { tokens: VORBEREITUNG_TOKENS, inhalt: toolUse(werkzeug, HINTERGRUND) };
  if (werkzeug) return { tokens: UEBERSETZUNG_TOKENS, inhalt: toolUse(werkzeug, { texte: uebersetzungNachSchema(anfrage, [FERTIGER_ANRUF.summary], () => AUF_SPANISCH) }) };
  const verlauf = JSON.stringify(anfrage.messages);
  const { summary, tokens } = GESPRAECHE.find(({ gesagt }) => verlauf.includes(gesagt));
  return { tokens, inhalt: text(JSON.stringify({ summary, objective_achieved: true, actionItems: [] })) };
}

function abgeschnitten(inhalt, anteil) {
  if (inhalt.type === "tool_use") return { ...inhalt, input: {} };
  return text(inhalt.text.slice(0, Math.floor(inhalt.text.length * anteil)));
}

function antwortWieHaiku55(anfrage) {
  const nachricht = (inhalt, tokens) => ({ ...makeJsonMessage("msg_haiku_5_5")([inhalt]), model: anfrage.model, usage: { input_tokens: 1000, output_tokens: tokens } });
  const grenze = anfrage.max_tokens;
  const erzwungen = ["tool", "any"].includes(anfrage.tool_choice?.type);
  if (!erzwungen && anfrage.thinking?.type !== "disabled") {
    return { ...nachricht({ type: "thinking", thinking: "", signature: "erfunden" }, grenze), stop_reason: "max_tokens" };
  }
  const { inhalt, tokens } = vollstaendigeAntwort(anfrage);
  if (tokens <= grenze) return nachricht(inhalt, tokens);
  return { ...nachricht(abgeschnitten(inhalt, grenze / tokens), grenze), stop_reason: "max_tokens" };
}

async function starteModell() {
  return starteAnbieterServer(({ body, res, vermerke }) => {
    const anfrage = JSON.parse(body);
    vermerke(anfrage);
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify(antwortWieHaiku55(anfrage)));
  });
}

const laufend = ({ id, gesagt }) =>
  mitGespraech(seedLaufenderAnruf({ id, twilioSid: `CA${id}`, to: ZIEL, language: "de", transcript: [{ role: "user", text: gesagt, at: GESPRAECH_VOM }] }));

const fertig = seedCall({
  id: FERTIGER_ANRUF.id,
  to: ZIEL,
  language: "de",
  status: "completed",
  startedAt: GESPRAECH_VOM,
  answeredAt: GESPRAECH_VOM,
  endedAt: GESPRAECH_VOM,
  summary: FERTIGER_ANRUF.summary,
  result: { reached: "person", counterpartyAnswer: null, nextSteps: [] },
});

let modell;
let gespraeche;
let hermes;

const starteHermes = (modell, env) =>
  starteHermesAufTestdatenbank({
    seed: {
      ...seedState({ ...seedWithTelnyxNumber(), calls: [...GESPRAECHE.map(laufend), fertig] }),
      settings: { [BOOTSTRAP_TENANT_ID]: { allowSummaries: true } },
    },
    env: { ANTHROPIC_BASE_URL: modell.url, ANTHROPIC_API_KEY: "test-haiku-5-5-key", RETENTION_DAYS: "3650", ...gespraeche.env, ...env },
  });

async function beendeAnruf(t, srv, id) {
  const bisher = srv.stdout.length;
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${id}`, {
    method: "POST",
    headers: TELNYX_TEST_SIGNATURE_HEADERS,
    body: new URLSearchParams({ CallSid: `CA${id}`, CallStatus: "completed" }),
  });
  assert.equal(antwort.status, HTTP_OK);
  return srv.warteBis(t, async () => {
    const stand = await srv.leseSpeicher();
    const meldung = stand.notifications.find(({ callId }) => callId === id)?.body;
    if (meldung === undefined && !srv.stdout.slice(bisher).includes("[summary]")) return null;
    return { summary: stand.calls.find((anruf) => anruf.id === id).summary, meldung };
  });
}

async function zusammenfassungAufSpanisch(srv) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls/${FERTIGER_ANRUF.id}?language=es`);
  assert.equal(antwort.status, HTTP_OK);
  return (await antwort.json()).summary;
}

before(async () => {
  modell = await starteModell();
  gespraeche = await starteFertigeGespraeche(GESPRAECHE.map(laufend));
  hermes = await starteHermes(modell, { LLM_MODEL: HAIKU_5_5 });
}, { timeout: ZEITGRENZE_MS });

after(async () => {
  await hermes?.stop();
  await gespraeche?.close();
  await modell?.close();
});

for (const [fall, { id, summary }] of [
  ["Nach einem Anruf steht die Zusammenfassung von Haiku 5.5 am Anruf und in der Meldung", KURZES_GESPRAECH],
  ["Eine Zusammenfassung mit 1950 Tokens kommt vollständig an", LANGES_GESPRAECH],
]) {
  test(fall, { timeout: ZEITGRENZE_MS }, async (t) => {
    const ergebnis = await beendeAnruf(t, hermes, id);
    assert.equal(ergebnis.summary, summary, "Zusammenfassung am Anruf");
    assert.ok(ergebnis.meldung?.endsWith(summary), `Meldung an den Kunden: ${ergebnis.meldung}`);
  });
}

test("Eine Übersetzung mit 5200 Tokens kommt an, nicht der deutsche Ausgangstext", { timeout: ZEITGRENZE_MS }, async () => {
  assert.equal(await zusammenfassungAufSpanisch(hermes), AUF_SPANISCH);
});

test("Ohne PRECALL_BRIEFING_MODEL bereitet das Modell aus LLM_MODEL den Anruf vor, und der Hintergrund mit 910 Tokens steht am Anruf", { timeout: ZEITGRENZE_MS }, async (t) => {
  const telefonie = await starteErfolgreicheAttrappe("haiku-5-5", [BOOTSTRAP_TENANT_ID]);
  t.after(() => telefonie.close());
  const srv = await starteHermes(modell, {
    ...telefonie.env,
    SKIP_TWILIO_SIGNATURE_CHECK: "true",
    LLM_MODEL: HAIKU_5_5,
    PRECALL_BRIEFING_MODEL: "",
    PRECALL_BRIEFING_ENABLED: "true",
    ASSISTANT_CONTEXT_ENABLED: "true",
  });
  t.after(() => srv.stop());
  const antwort = await placeCall(srv, ZIEL_MIT_VORBEREITUNG);
  assert.equal(antwort.status, HTTP_OK, await antwort.text());
  const vorbereitungen = modell.anfragen.filter(({ tool_choice: wahl }) => wahl?.name === "hintergrund");
  assert.deepEqual(vorbereitungen.map(({ model }) => model), [HAIKU_5_5]);
  const { calls } = await srv.leseSpeicher();
  assert.deepEqual(calls.find(({ to }) => to === ZIEL_MIT_VORBEREITUNG).context, HINTERGRUND);
});

const MODELLWERTE = ["LLM_PROVIDER", "LLM_MODEL", "PRECALL_BRIEFING_MODEL"];

function modellwerteAus(datei, name) {
  const { services } = parse(readFileSync(new URL(`../../${datei}`, import.meta.url), "utf8"));
  const { envVars } = services.find((dienst) => dienst.name === name);
  return Object.fromEntries(envVars.filter(({ key }) => MODELLWERTE.includes(key)).map(({ key, value }) => [key, value]));
}

for (const [datei, dienst] of [
  ["render.yaml", "Hermes"],
  ["render-staging.yaml", "hermes-staging"],
]) {
  test(`Mit den Werten aus ${datei} fragt Hermes für Zusammenfassung und Übersetzung Haiku 5.5 an`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const eigenesModell = await starteModell();
    t.after(() => eigenesModell.close());
    const srv = await starteHermes(eigenesModell, modellwerteAus(datei, dienst));
    t.after(() => srv.stop());
    await beendeAnruf(t, srv, KURZES_GESPRAECH.id);
    await zusammenfassungAufSpanisch(srv);
    const angefragt = eigenesModell.anfragen.map(({ model, tools }) => [tools ? "Übersetzung" : "Zusammenfassung", model]);
    assert.deepEqual(Object.fromEntries(angefragt), { Zusammenfassung: HAIKU_5_5, Übersetzung: HAIKU_5_5 });
  });
}
