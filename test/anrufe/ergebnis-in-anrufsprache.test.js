import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, test } from "node:test";
import vm from "node:vm";

import { makeJsonMessage, text, toolUse } from "../anthropic-sse-fixtures.js";
import { starteAnbieterServer } from "../gemeinsam/anbieter-attrappe.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { ausgelieferteWidgets, skriptbloecke } from "../gemeinsam/hilfe-7235-widgets.js";
import { mcpPost, readToolResult, seedCall, seedState, toolCall } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { bisEreignis } from "./hermes-mit-postgres.js";

const FRIST_MS = 15000;
const HTTP_OK = 200;
const ANRUFSPRACHE = "es";
const TENANT = seedCall().tenantId;
const KURZ = "Kurz.";
const ANGENOMMEN_UM = "2026-01-01T00:00:00.000Z";
const BEENDET_UM = "2026-01-01T00:05:00.000Z";
const TERMIN_AM = "2026-12-08T10:00";
const TERMIN_UHRZEIT = "10:00";
const BESTAETIGER = "Weber";
const VORLAEUFIGE_ZUSAMMENFASSUNG = "Provider draft summary: the caller asked about a table.";
const ERGEBNIS_NOCH_OFFEN = "Result being evaluated";
const PLATZHALTER = /\{[^}]+\}/g;
const MARKE_DER_UEBERSETZUNG = /«([a-z-]+):([0-9a-f]{8})»/g;
const SPRACHCODE_IN_ANWEISUNG = /"([a-z]{2,3}(?:-[A-Za-z0-9]+)*)"/;
const BELIEBIGE_ANRUFSPRACHE = /(^|[^\p{L}-])es([^\p{L}-]|$)/u;

const ENGLISCH_ODER_DEUTSCH = Object.freeze([
  "Not done",
  "Confirmed by",
  "Appointment date",
  "Nothing was confirmed",
  "Next step",
  "not stated",
  "the other side",
  "The call did not go through",
  "reason:",
  "the line was busy",
  "Nicht erledigt",
  "Bestätigt von",
  "Zum Termin",
  "nicht zustande gekommen",
  "Grund:",
  "besetzt",
]);

const TERMIN_TAG = new Date(Date.UTC(2026, 11, 8, 10, 0));
const DATUMSFORMEN_DER_ANRUFSPRACHE = new Set(
  [
    {},
    { dateStyle: "short" },
    { dateStyle: "medium" },
    { dateStyle: "long" },
    { dateStyle: "full" },
    { day: "2-digit", month: "2-digit", year: "numeric" },
    { day: "numeric", month: "long", year: "numeric" },
  ].map((form) => new Intl.DateTimeFormat(ANRUFSPRACHE, { ...form, timeZone: "UTC" }).format(TERMIN_TAG)),
);

const AGENT = { role: "agent", text: "Hola, llamo por una cita." };
const ZUSAGE = [AGENT, { role: "caller", text: "Weber al habla, el martes va bien." }];
const NUR_AGENT = [AGENT];
const AUF_BAND = [AGENT, { role: "caller", text: "Ha llegado al buzón de voz." }];
const ABSAGE = [AGENT, { role: "caller", text: "No, eso no lo hacemos." }];
const TERMIN = { appointment_task: true, appointment_at: TERMIN_AM, confirmed_by: BESTAETIGER };
const BESTAETIGT = { objective_achieved: true, confirmed_by_counterparty: true, confirmation_quote: "el martes va bien" };

const FAELLE = Object.freeze({
  terminBestaetigt: { transcript: ZUSAGE, modell: { ...BESTAETIGT, ...TERMIN } },
  terminOffen: { transcript: ZUSAGE, modell: { objective_achieved: true, ...TERMIN } },
  nurMenue: { transcript: NUR_AGENT, modell: TERMIN },
  nurMailbox: { transcript: AUF_BAND, modell: { mailbox_only: true } },
  abgelehnt: { transcript: ABSAGE, modell: { declined: true } },
});

const ANRUF_MIT_VORLAEUFIGER_ZUSAMMENFASSUNG = "call_7652_h7_vorlaeufig";
const GESCHEITERTER_ANRUF = "call_7652_h7_besetzt";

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
let srv;
let stand;
const auswertungen = new Map();

function antworteWieModell({ body, res }) {
  const anfrage = JSON.parse(body);
  const system = textDerAnweisung(anfrage.system);
  res.setHeader("content-type", "application/json");
  const werkzeug = anfrage.tool_choice?.name ?? anfrage.tools?.[0]?.name;
  if (werkzeug) {
    const sprache = SPRACHCODE_IN_ANWEISUNG.exec(system)?.[1] ?? "unbekannt";
    const texte = Object.fromEntries(angefragteSchluessel(anfrage).map((schluessel) => [schluessel, uebersetzung(schluessel, sprache)]));
    return res.end(JSON.stringify(makeJsonMessage("msg_7652_texte")([toolUse(werkzeug, { texte })])));
  }
  const name = Object.keys(FAELLE).find((key) => body.includes(marke(key)));
  if (name) auswertungen.set(name, system);
  const antwort = JSON.stringify({ summary: KURZ, actionItems: [], ...FAELLE[name]?.modell });
  return res.end(JSON.stringify(makeJsonMessage("msg_7652_auswertung")([text(antwort)])));
}

const abgeschlossen = ([name, fall]) =>
  seedCall({
    id: kennung(name),
    goal: marke(name),
    direction: "outbound",
    language: ANRUFSPRACHE,
    status: "completed",
    answeredAt: ANGENOMMEN_UM,
    endedAt: BEENDET_UM,
    transcript: fall.transcript.map((zeile) => ({ ...zeile, at: ANGENOMMEN_UM })),
  });

before(async () => {
  modell = await starteAnbieterServer((anfrage) => antworteWieModell(anfrage));
  const calls = Object.entries(FAELLE).map(abgeschlossen);
  const vorlaeufig = seedCall({
    id: ANRUF_MIT_VORLAEUFIGER_ZUSAMMENFASSUNG,
    direction: "outbound",
    language: ANRUFSPRACHE,
    status: "completed",
    answeredAt: ANGENOMMEN_UM,
    endedAt: BEENDET_UM,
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
  srv = await starteHermesAufPglite({
    env: { ANTHROPIC_BASE_URL: modell.url, ANTHROPIC_API_KEY: "test-7652-key", MCP_UI_ENABLED: "true" },
    seed: seedState({
      tenants: [{ id: TENANT, status: "active", ownerName: "Jonas Beispiel" }],
      settings: { allowSummaries: true },
      calls: [...calls, vorlaeufig, gescheitert],
    }),
  });
  for (const call of calls) {
    const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${call.id}`, {
      method: "POST",
      body: new URLSearchParams({ CallStatus: "completed" }),
    });
    assert.equal(antwort.status, HTTP_OK);
  }
  stand = await bisEreignis(
    () => srv.leseSpeicher(),
    (s) => calls.every((c) => s.notifications.some((m) => m.callId === c.id)),
    { signal: AbortSignal.timeout(FRIST_MS) },
  );
});

after(async () => {
  await srv?.stop();
  await modell?.close();
});

const zusammenfassungVon = (name) => String(stand.calls.find((call) => call.id === kennung(name))?.summary ?? "");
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

test("Kriterium 12: die Zusammenfassung eines Anrufs in es wird beim Zusammenfassungsmodell ausdruecklich in es angefordert", () => {
  for (const name of Object.keys(FAELLE)) {
    const anweisung = auswertungen.get(name);
    assert.ok(anweisung, `${name}: das Zusammenfassungsmodell wurde gefragt`);
    assert.match(anweisung, BELIEBIGE_ANRUFSPRACHE, `${name}: die Systemanweisung verlangt die Zusammenfassung in der Sprache ${ANRUFSPRACHE}`);
  }
});

for (const name of Object.keys(FAELLE)) {
  test(`Kriterium 13: ${name} in es haengt an die Zusammenfassung nur Saetze in der Anrufsprache an`, async () => {
    const satz = zusammenfassungVon(name);
    assert.ok(satz.startsWith(`${KURZ} `), `${name}: an die Zusammenfassung ist ein Satz angehaengt: ${satz}`);
    pruefeInAnrufsprache(satz, name);
    const ergebnis = await werkzeug("get_call_result", { call_id: kennung(name) });
    assert.equal(ergebnis.structuredContent.result_summary, satz, `${name}: get_call_result liefert dieselbe Zusammenfassung`);
  });
}

test("Kriterium 13: Grund- und Terminsaetze in es sind je Grund verschieden, und der offene Termin steht nach dem Grundsatz", () => {
  const offen = markenIn(zusammenfassungVon("terminOffen"));
  const menue = markenIn(zusammenfassungVon("nurMenue"));
  assert.deepEqual(menue.slice(-offen.length), offen, "nach dem Menue-Grund folgt derselbe Satz wie beim offenen Termin");
  const grundMenue = menue.slice(0, -offen.length).join(" ");
  const grundMailbox = markenIn(zusammenfassungVon("nurMailbox")).join(" ");
  const grundAbgelehnt = markenIn(zusammenfassungVon("abgelehnt")).join(" ");
  assert.ok(grundMenue !== "", "nur Menue nennt einen eigenen Grundsatz");
  assert.equal(new Set([grundMenue, grundMailbox, grundAbgelehnt, offen.join(" ")]).size, 4, "menu-only, mailbox, declined und offener Termin haben je einen eigenen Satz");
});

test("Kriterium 13: der bestaetigte Termin in es nennt Bestaetiger, Uhrzeit und das Datum im Format der Anrufsprache", () => {
  const satz = zusammenfassungVon("terminBestaetigt");
  assert.ok(satz.includes(`who=‹${BESTAETIGER}›`), `der Bestaetiger steht im Satz: ${satz}`);
  assert.ok(satz.includes(`time=‹${TERMIN_UHRZEIT}›`), `die Uhrzeit steht im Satz: ${satz}`);
  const datum = /date=‹([^›]*)›/.exec(satz)?.[1];
  assert.ok(DATUMSFORMEN_DER_ANRUFSPRACHE.has(datum), `das Datum ${String(datum)} steht im Format von ${ANRUFSPRACHE} (${[...DATUMSFORMEN_DER_ANRUFSPRACHE].join(" | ")})`);
});

test("Kriterium 13: der Text eines gescheiterten Anrufs in es steht in result_summary in der Anrufsprache", async () => {
  const ergebnis = await werkzeug("get_call_result", { call_id: GESCHEITERTER_ANRUF });
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  pruefeInAnrufsprache(String(ergebnis.structuredContent.result_summary), "gescheiterter Anruf");
});

const WIDGETS = await ausgelieferteWidgets();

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
  const skripte = skriptbloecke(WIDGETS.call);
  vm.runInContext(skripte.find((code) => code.includes("HermesI18n = {")), fenster);
  vm.runInContext(skripte.find((code) => code.includes("function init()")), fenster);
  hole('[data-mcp="call_id"]').textContent = ANRUF_MIT_VORLAEUFIGER_ZUSAMMENFASSUNG;
  const melde = ({ _meta, structuredContent }) => {
    for (const fn of hoerer) fn({ data: { method: "ui/notifications/tool-result", params: { _meta, structuredContent } } });
  };
  return { melde, zusammenfassung: () => hole('[data-mcp="result_summary"]').textContent };
}

test("Kriterium 12: get_call_result zeigt ohne Ergebnis keine vorlaeufige Zusammenfassung des Anbieters, das Widget zeigt den Platzhalter in der Anrufsprache", async () => {
  const status = await werkzeug("get_call_status", { call_id: ANRUF_MIT_VORLAEUFIGER_ZUSAMMENFASSUNG });
  const ergebnis = await werkzeug("get_call_result", { call_id: ANRUF_MIT_VORLAEUFIGER_ZUSAMMENFASSUNG });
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
