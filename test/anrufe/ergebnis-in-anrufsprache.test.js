import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, test } from "node:test";
import vm from "node:vm";

import { makeJsonMessage, text, toolUse } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitGespraech, starteFertigeGespraeche } from "../gemeinsam/fertige-gespraeche.js";
import { ausgelieferteWidgets, kartenSkript } from "../gemeinsam/hilfe-7235-widgets.js";
import { ergebniszeileDerKarte } from "../helpers/anrufkarte-ergebniszeile.js";
import { mcpPost, readToolResult, seedCall, seedState, toolCall, seedLaufenderAnruf } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const WIDGETS = await ausgelieferteWidgets();
const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const ANRUFSPRACHE = "es";
const TENANT = seedCall().tenantId;
const KURZ = "Kurz.";
const ANGENOMMEN_UM = "2026-01-01T00:00:00.000Z";
const BEENDET_UM = "2026-01-01T00:05:00.000Z";
const VORLAEUFIGE_ZUSAMMENFASSUNG = "Provider draft summary: the caller asked about a table.";
const ERGEBNIS_NOCH_OFFEN = "Result being evaluated";
const PLATZHALTER = /\{[^}]+\}/g;
const MARKE_DER_UEBERSETZUNG = /«([a-z-]+):([0-9a-f]{8})»/g;
const SPRACHCODE_IN_ANWEISUNG = /"([a-z]{2,3}(?:-[A-Za-z0-9]+)*)"/;
const BELIEBIGE_ANRUFSPRACHE = /(^|[^\p{L}-])es([^\p{L}-]|$)/u;

const ENGLISCH_ODER_DEUTSCH = Object.freeze([
  "No person was reached",
  "Only a voicemail",
  "The call did not go through",
  "reason:",
  "the line was busy",
  "keine Person",
  "nicht zustande gekommen",
  "Grund:",
  "besetzt",
]);

const AGENT = { role: "agent", text: "Hola, llamo por una cita." };
const NUR_AGENT = [AGENT];
const AUF_BAND = [AGENT, { role: "caller", text: "Ha llegado al buzón de voz." }];
const ABSAGE = [AGENT, { role: "caller", text: "No, eso no lo hacemos." }];

const FAELLE = Object.freeze({
  nurMenue: { transcript: NUR_AGENT, modell: { reached: "person" } },
  nurMailbox: { transcript: AUF_BAND, modell: { reached: "mailbox" } },
  abgelehnt: { transcript: ABSAGE, modell: { reached: "person", counterparty_answer: { kind: "declined", text: "No hacen eso.", quote: "eso no lo hacemos" } } },
});

const FAELLE_MIT_SATZ = Object.freeze(["nurMenue", "nurMailbox"]);
const FEHLSCHLAG_ANFANG = "The call did not go through.";
const ABFRAGESPRACHE = "de";
const MAILBOX_SATZ_ENGLISCH = "Only a voicemail box was reached, no person.";
const ANRUFSPRACHE_MIT_REGION = "en-US";
const UNBEKANNTER_GRUND = "grund-7784-unbekannt";

const MUTANTEN_FAELLE = Object.freeze({
  mailboxEnglischMitRegion7784: { language: ANRUFSPRACHE_MIT_REGION, transcript: AUF_BAND, modell: { reached: "mailbox" } },
});

const ANRUF_MIT_VORLAEUFIGER_ZUSAMMENFASSUNG = "call_7652_h7_vorlaeufig";
const GESCHEITERTER_ANRUF = "call_7652_h7_besetzt";
const GESCHEITERT_UNBEKANNT = "call_7784_unbekannter_grund";
const NICHT_ANGENOMMEN = "call_7882_keine_antwort";

const marke = (name) => `Auftrag 7652 ${name}.`;
const kennung = (name) => `call_7652_h7_${name}`;
const kurzHash = (schluessel) => createHash("sha256").update(schluessel).digest("hex").slice(0, 8);

function inhaltDerNachrichten(anfrage) {
  return (anfrage.messages ?? [])
    .map(({ content }) => (typeof content === "string" ? content : (content ?? []).map((teil) => teil?.text ?? "").join("")))
    .join("\n");
}

function angefragteSchluessel(anfrage) {
  const inhalt = inhaltDerNachrichten(anfrage);
  const kandidaten = [inhalt, inhalt.slice(inhalt.indexOf("["), inhalt.lastIndexOf("]") + 1), inhalt.slice(inhalt.indexOf("{"), inhalt.lastIndexOf("}") + 1)];
  for (const kandidat of kandidaten) {
    try {
      const wert = JSON.parse(kandidat);
      if (Array.isArray(wert)) return wert.filter((eintrag) => typeof eintrag === "string");
      if (wert && typeof wert === "object") return Object.keys(wert);
    } catch {
      continue;
    }
  }
  return [];
}

function uebersetzung(schluessel, sprache) {
  const platzhalter = (schluessel.match(PLATZHALTER) ?? []).map((name) => `${name.slice(1, -1)}=‹${name}›`);
  return [`«${sprache}:${kurzHash(schluessel)}»`, ...platzhalter].join(" ");
}

const textDerAnweisung = (system) => (Array.isArray(system) ? system.map((teil) => String(teil?.text ?? "")).join("\n") : String(system ?? ""));

let modell;
let gespraeche;
let srv;
let stand;
const auswertungen = new Map();
const uebersetzungsanfragen = new Map();
const angefragteTexte = new Set();

const fallIn = (faelle, body) => Object.keys(faelle).find((key) => body.includes(marke(key)));

function zaehleUebersetzung(sprache) {
  uebersetzungsanfragen.set(sprache, (uebersetzungsanfragen.get(sprache) ?? 0) + 1);
}

function modellAntwortFuer(body) {
  const mutantenFall = fallIn(MUTANTEN_FAELLE, body);
  return mutantenFall ? MUTANTEN_FAELLE[mutantenFall].modell : FAELLE[fallIn(FAELLE, body)]?.modell;
}

function antworteWieModell({ body, res }) {
  const anfrage = JSON.parse(body);
  const system = textDerAnweisung(anfrage.system);
  res.setHeader("content-type", "application/json");
  const werkzeug = anfrage.tool_choice?.name ?? anfrage.tools?.[0]?.name;
  if (werkzeug) {
    const sprache = SPRACHCODE_IN_ANWEISUNG.exec(system)?.[1] ?? "unbekannt";
    zaehleUebersetzung(sprache);
    for (const schluessel of angefragteSchluessel(anfrage)) angefragteTexte.add(schluessel);
    const texte = Object.fromEntries(angefragteSchluessel(anfrage).map((schluessel) => [schluessel, uebersetzung(schluessel, sprache)]));
    return res.end(JSON.stringify(makeJsonMessage("msg_7652_texte")([toolUse(werkzeug, { texte })])));
  }
  const name = fallIn(FAELLE, body);
  if (name) auswertungen.set(name, system);
  const antwort = JSON.stringify({ summary: KURZ, actionItems: [], ...modellAntwortFuer(body) });
  return res.end(JSON.stringify(makeJsonMessage("msg_7652_auswertung")([text(antwort)])));
}

const abgeschlossen = ([name, fall]) =>
  mitGespraech(seedLaufenderAnruf({
    id: kennung(name),
    goal: marke(name),
    direction: "outbound",
    language: fall.language ?? ANRUFSPRACHE,
    transcript: fall.transcript.map((zeile) => ({ ...zeile, at: ANGENOMMEN_UM })),
  }));

before(async (t) => {
  modell = await starteAnbieterServer((anfrage) => antworteWieModell(anfrage));
  const calls = [...Object.entries(FAELLE), ...Object.entries(MUTANTEN_FAELLE)].map(abgeschlossen);
  const vorlaeufig = seedCall({
    id: ANRUF_MIT_VORLAEUFIGER_ZUSAMMENFASSUNG,
    direction: "outbound",
    language: ANRUFSPRACHE,
    status: "completed",
    answeredAt: ANGENOMMEN_UM,
    endedAt: BEENDET_UM,
    auswertung: "offen",
    summary: VORLAEUFIGE_ZUSAMMENFASSUNG,
    result: null,
    objectiveAchieved: null,
  });
  const gescheitert = seedCall({
    id: GESCHEITERTER_ANRUF,
    direction: "outbound",
    language: ANRUFSPRACHE,
    status: "failed",
    failureReason: "busy",
    summary: null,
  });
  const gescheitertUnbekannt = seedCall({
    id: GESCHEITERT_UNBEKANNT,
    direction: "outbound",
    language: ANRUFSPRACHE,
    status: "failed",
    failureReason: UNBEKANNTER_GRUND,
    summary: null,
  });
  const nichtAngenommen = seedCall({
    id: NICHT_ANGENOMMEN,
    direction: "outbound",
    language: ANRUFSPRACHE,
    status: "failed",
    failureReason: "no-answer",
    summary: null,
  });
  gespraeche = await starteFertigeGespraeche(calls);
  srv = await starteHermesAufPglite({
    env: { ...gespraeche.env, ANTHROPIC_BASE_URL: modell.url, ANTHROPIC_API_KEY: "test-7652-key", MCP_UI_ENABLED: "true" },
    seed: seedState({
      tenants: [{ id: TENANT, status: "active", ownerName: "Jonas Beispiel" }],
      settings: { allowSummaries: true },
      calls: [...calls, vorlaeufig, gescheitert, gescheitertUnbekannt, nichtAngenommen],
    }),
  });
  for (const call of calls) {
    const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${call.id}`, {
      method: "POST",
      body: new URLSearchParams({ CallStatus: "completed" }),
    });
    assert.equal(antwort.status, HTTP_OK);
  }
  stand = await srv.warteBis(t, async () => {
    const gelesen = await srv.leseSpeicher();
    return calls.every((c) => gelesen.notifications.some((m) => m.callId === c.id)) && gelesen;
  });
}, { timeout: ZEITGRENZE_MS });

after(async () => {
  await srv?.stop();
  await modell?.close();
  await gespraeche?.close();
});

const zusammenfassungVon = (name) => stand.calls.find((call) => call.id === kennung(name))?.summary ?? null;
const markenIn = (satz) => [...satz.matchAll(MARKE_DER_UEBERSETZUNG)].map(([treffer]) => treffer);
const werkzeug = async (name, args) => readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall(name, args)));

function pruefeInAnrufsprache(satz, wo) {
  const marken = markenIn(satz);
  assert.ok(marken.length > 0, `${wo}: der angehaengte Satz kommt aus den Texten der Anrufsprache ${ANRUFSPRACHE}: ${satz}`);
  for (const markeDerUebersetzung of marken) {
    assert.ok(markeDerUebersetzung.startsWith(`«${ANRUFSPRACHE}:`), `${wo}: Texte fuer ${ANRUFSPRACHE} angefragt, nicht ${markeDerUebersetzung}`);
  }
  for (const fremd of ENGLISCH_ODER_DEUTSCH) {
    assert.ok(!satz.includes(fremd), `${wo}: kein englischer oder deutscher Satz ("${fremd}") in ${satz}`);
  }
  return marken;
}

const KARTEN = new Map();

async function karteVon(name, sprache = ANRUFSPRACHE) {
  const schluessel = `${name}:${sprache}`;
  if (!KARTEN.has(schluessel)) {
    const ergebnis = await werkzeug("get_call_result", { call_id: kennung(name), language: sprache });
    assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
    const karte = ergebniszeileDerKarte(WIDGETS.call, { meta: ergebnis._meta, ergebnis: ergebnis.structuredContent });
    KARTEN.set(schluessel, { ergebnis: ergebnis.structuredContent, zeile: karte.text });
  }
  return KARTEN.get(schluessel);
}

async function angehaengtInDerKarte(name, sprache = ANRUFSPRACHE) {
  const { ergebnis, zeile } = await karteVon(name, sprache);
  assert.equal(ergebnis.result_summary, KURZ, `${name}: der Server haengt keinen Satz an result_summary an, die Karte setzt ihn zusammen`);
  assert.ok(zeile.startsWith(`${KURZ} `), `${name}: die Karte haengt an die Zusammenfassung einen Satz an: ${zeile}`);
  return zeile.slice(KURZ.length + 1);
}

test("Kriterium 12: die Zusammenfassung eines Anrufs in es wird beim Zusammenfassungsmodell ausdruecklich in es angefordert", () => {
  for (const name of Object.keys(FAELLE)) {
    const anweisung = auswertungen.get(name);
    assert.ok(anweisung, `${name}: das Zusammenfassungsmodell wurde gefragt`);
    assert.match(anweisung, BELIEBIGE_ANRUFSPRACHE, `${name}: die Systemanweisung verlangt die Zusammenfassung in der Sprache ${ANRUFSPRACHE}`);
  }
});

for (const name of FAELLE_MIT_SATZ) {
  test(`Kriterium 13: ${name} in es haengt an die Zusammenfassung nur Saetze in der Anrufsprache an`, async () => {
    assert.equal(zusammenfassungVon(name), KURZ, `${name}: die gespeicherte Zusammenfassung traegt keinen angehaengten Satz`);
    const { ergebnis } = await karteVon(name);
    assert.equal(ergebnis.result_summary, KURZ, `${name}: get_call_result liefert die Zusammenfassung ohne Satz`);
    pruefeInAnrufsprache(await angehaengtInDerKarte(name), name);
  });
}

test("Kriterium 13: Mailbox und keine Person haben in es je einen eigenen Satz", async () => {
  const [keinePerson, mailbox] = await Promise.all(FAELLE_MIT_SATZ.map(async (name) => markenIn(await angehaengtInDerKarte(name)).join(" ")));
  assert.notEqual(keinePerson, mailbox);
});

test("eine Absage der Gegenseite bekommt in der Karte keinen eigenen Satz, sie steht in der Zusammenfassung und in counterparty_answer", async () => {
  const { ergebnis, zeile } = await karteVon("abgelehnt");
  assert.deepEqual(ergebnis.counterparty_answer, { kind: "declined", text: "No hacen eso." });
  assert.equal(zeile, KURZ);
});

test("Kriterium 3 (#7882): ein gescheiterter Anruf in es mit no-answer liefert bei Abfrage in de nur das Kennwort und fragt keinen Fehlschlagsatz an", async () => {
  const ergebnis = await werkzeug("get_call_result", { call_id: NICHT_ANGENOMMEN, language: ABFRAGESPRACHE });
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  assert.equal(ergebnis.structuredContent.result_summary, null, "ein gescheiterter Anruf traegt keinen Fehlschlagsatz in result_summary");
  assert.equal(ergebnis.structuredContent.failure_reason, "no-answer");
  const text = ergebnis.content.map((teil) => teil.text).join("\n");
  assert.match(text, /"failure_reason":"no-answer"/, `der Text an das Modell nennt das Kennwort: ${text}`);
  assert.doesNotMatch(text, /did not go through|nicht zustande gekommen/, `kein Fehlschlagsatz im Text an das Modell: ${text}`);
  assert.equal(angefragteTexte.has(FEHLSCHLAG_ANFANG), false, `das Uebersetzungsmodell bekommt den Schluessel "${FEHLSCHLAG_ANFANG}" nicht`);
});

test("Kriterium 4: get_call_result eines besetzten Anrufs in es nennt das Kennwort busy und keinen Satz", async () => {
  const ergebnis = await werkzeug("get_call_result", { call_id: GESCHEITERTER_ANRUF, language: ANRUFSPRACHE });
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  assert.equal(ergebnis.structuredContent.result_summary, null, "ein besetzter Anruf traegt keinen Fehlschlagsatz in result_summary");
  assert.equal(ergebnis.structuredContent.failure_reason, "busy");
});

test("Kriterium 5: get_call_result eines Anrufs in es mit unbekanntem Grund nennt nur das Kennwort, ohne Satz und ohne undefined", async () => {
  const ergebnis = await werkzeug("get_call_result", { call_id: GESCHEITERT_UNBEKANNT, language: ANRUFSPRACHE });
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  assert.equal(ergebnis.structuredContent.result_summary, null, "ein Anruf mit unbekanntem Grund traegt keinen Fehlschlagsatz in result_summary");
  assert.equal(ergebnis.structuredContent.failure_reason, UNBEKANNTER_GRUND);
  assert.ok(!JSON.stringify(ergebnis.structuredContent).includes("undefined"), "kein undefined im Ergebnis");
});

test("Kriterium 6: ein Mailbox-Anruf in en-US zeigt in der Karte in en den festen englischen Satz und fragt keine Uebersetzung an", async () => {
  assert.equal(zusammenfassungVon("mailboxEnglischMitRegion7784"), KURZ, "die gespeicherte Zusammenfassung traegt keinen angehaengten Satz");
  const satz = await angehaengtInDerKarte("mailboxEnglischMitRegion7784", "en");
  assert.equal(satz, MAILBOX_SATZ_ENGLISCH, `der feste englische Mailbox-Satz steht in der Karte: ${satz}`);
  assert.deepEqual(markenIn(satz), [], `keine Uebersetzungsmarke in ${satz}`);
  const englischAngefragt = [...uebersetzungsanfragen.keys()].filter((sprache) => sprache.toLowerCase().split("-")[0] === "en");
  assert.deepEqual(englischAngefragt, [], "fuer Englisch wurde keine Uebersetzung angefragt");
});

function anrufkarte() {
  const elemente = new Map();
  const element = () => {
    const attribute = new Map();
    return {
      textContent: "",
      className: "",
      style: {},
      children: [],
      getAttribute: (name) => attribute.get(name) ?? null,
      setAttribute: (name, wert) => attribute.set(name, String(wert)),
      removeAttribute: (name) => attribute.delete(name),
      appendChild() {},
      removeChild() {},
      addEventListener() {},
    };
  };
  const hole = (selektor) => {
    if (!elemente.has(selektor)) elemente.set(selektor, element());
    return elemente.get(selektor);
  };
  const hoerer = [];
  const nichts = () => 1;
  const fenster = { __hermesUiReady: true, parent: { postMessage() {} }, setInterval: nichts, clearInterval: nichts, setTimeout: nichts, clearTimeout: nichts };
  fenster.window = fenster;
  fenster.addEventListener = (art, fn) => art === "message" && hoerer.push(fn);
  fenster.dispatchEvent = nichts;
  fenster.CustomEvent = class {};
  fenster.document = {
    documentElement: { lang: "" },
    readyState: "complete",
    body: element(),
    querySelector: hole,
    querySelectorAll: () => [],
    createElement: element,
    addEventListener() {},
  };
  vm.createContext(fenster);
  vm.runInContext(kartenSkript(WIDGETS.call), fenster);
  hole('[data-mcp="call_id"]').textContent = ANRUF_MIT_VORLAEUFIGER_ZUSAMMENFASSUNG;
  const melde = ({ _meta, structuredContent }) => {
    for (const fn of hoerer) fn({ data: { method: "ui/notifications/tool-result", params: { _meta, structuredContent } } });
  };
  return { melde, zusammenfassung: () => hole('[data-mcp="result_summary"]').textContent };
}

test("Kriterium 12: get_call_result zeigt ohne Ergebnis keine vorlaeufige Zusammenfassung des Anbieters, das Widget zeigt den Platzhalter in der Anrufsprache", async () => {
  const status = await werkzeug("get_call_status", { call_id: ANRUF_MIT_VORLAEUFIGER_ZUSAMMENFASSUNG, language: ANRUFSPRACHE });
  const ergebnis = await werkzeug("get_call_result", { call_id: ANRUF_MIT_VORLAEUFIGER_ZUSAMMENFASSUNG, language: ANRUFSPRACHE });
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  assert.ok(
    !String(ergebnis.structuredContent.result_summary ?? "").includes(VORLAEUFIGE_ZUSAMMENFASSUNG),
    `ohne Ergebnis liefert get_call_result keine Zusammenfassung des Anbieters: ${String(ergebnis.structuredContent.result_summary)}`,
  );
  const platzhalter = ergebnis._meta?.["hermes/labels"]?.[ERGEBNIS_NOCH_OFFEN];
  assert.ok(String(platzhalter).startsWith(`«${ANRUFSPRACHE}:`), `die Beschriftungen der Anrufsprache kommen mit: ${JSON.stringify(ergebnis._meta)}`);
  const karte = anrufkarte();
  karte.melde(status);
  karte.melde(ergebnis);
  assert.equal(karte.zusammenfassung(), platzhalter, "das Widget zeigt den Platzhalter in der Anrufsprache statt der vorlaeufigen Zusammenfassung");
});
