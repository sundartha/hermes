import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";

import { ANTHROPIC_SCHLUESSEL_BEISPIEL } from "./erfundene-geheimnisse.js";
import { starteListenUebersetzer, uebersetzung } from "../helpers/uebersetzer-jeder-liste.js";
import { STATUSFELDER } from "../helpers/statusfelder.js";

const HTTP_OK = 200;
const SITZUNGSSPRACHE = "de";
const CALL_ID = "call_sitzung_1";
const BESCHRIFTUNGEN = "hermes/labels";
const BEGINN = "2026-12-09T09:00:00.000Z";
const ZUSAMMENFASSUNGEN_UND_PERSOENLICHE_DATEN = Object.freeze({ allowSummaries: true, allowPersonalData: true, allowBankData: false });
const BERECHTIGUNG = Object.freeze({
  en: "May share summaries and personal data",
  de: "Darf Zusammenfassungen und persönliche Daten weitergeben",
  fr: "Peut partager les résumés et les données personnelles",
});
const DATUM_EN = { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" };
const ENGLISCHES_DATUMSFORMAT = "en-GB";

const modell = await starteListenUebersetzer();
process.env.ANTHROPIC_BASE_URL = modell.url;
process.env.ANTHROPIC_API_KEY = ANTHROPIC_SCHLUESSEL_BEISPIEL;
const { registerTools } = await import("../../src/mcp/mcp-tools.ts");
const { mitTexterzeugung } = await import("../helpers/texterzeugung.js");

const antworten = {
  state: {
    agent: { number: "+4915110000095", owner: "Kunde" },
    usage: { calls: 1 },
    settings: ZUSAMMENFASSUNGEN_UND_PERSOENLICHE_DATEN,
    calls: [],
    ...STATUSFELDER,
  },
  anruf: null,
  consult: { event: "done", eventId: null, questions: [] },
  inbox: {
    entries: [
      {
        call_id: CALL_ID,
        caller: "+4930123",
        started_at: BEGINN,
        result_summary: "Rueckruf erbeten",
        result_pending: false,
        no_next_steps: false,
        action_items: [],
        reached: null,
        counterparty_answer: null,
        next_steps: [],
      },
    ],
    remaining: 0,
  },
};

function antwortFuer(url) {
  if (url.includes("/consult")) return antworten.consult;
  if (url.startsWith("/api/calls/")) return antworten.anruf;
  if (url.startsWith("/api/inbox")) return antworten.inbox;
  return antworten.state;
}

const gateway = http.createServer((anfrage, antwort) => {
  anfrage.resume();
  anfrage.on("end", () => {
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    antwort.end(JSON.stringify(antwortFuer(anfrage.url)));
  });
});

before(async () => {
  await new Promise((bereit) => gateway.listen(0, "127.0.0.1", bereit));
  process.env.GATEWAY_URL = `http://127.0.0.1:${String(gateway.address().port)}`;
});

after(async () => {
  gateway.closeAllConnections();
  await new Promise((fertig) => gateway.close(fertig));
  await modell.close();
});

function werkzeugeDerSitzung(sitzungssprache = SITZUNGSSPRACHE) {
  const werkzeuge = new Map();
  registerTools(
    { registerTool: (name, _konfiguration, handler) => werkzeuge.set(name, handler), registerResource() {} },
    mitTexterzeugung({ identity: null, scopedTenant: "t_sitzung", consultAllowed: true, uiHost: { enabled: true }, language: sitzungssprache }),
  );
  return werkzeuge;
}

const anfragenMitSatz = (satz) => modell.anfragen().filter(({ schluessel }) => schluessel.includes(satz));

test("Kriterium 5: in de, en und fr steht der feste Berechtigungssatz der Anfragesprache, ohne eigene Modellanfrage dafuer", async () => {
  const werkzeuge = werkzeugeDerSitzung();
  for (const sprache of ["fr", "en", "de"]) {
    const ergebnis = await werkzeuge.get("get_agent_status")({ language: sprache });
    assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
    assert.equal(ergebnis.structuredContent.permissions, BERECHTIGUNG[sprache], `der Berechtigungssatz steht in der Sprache der Anfrage (${sprache})`);
  }
  assert.deepEqual(anfragenMitSatz(BERECHTIGUNG.en), [], "fuer de, en und fr wird der Berechtigungssatz nicht beim Modell angefragt");
});

test("Kriterium 5: in es wird der englische Berechtigungssatz uebersetzt, Beschriftungen und Satz kommen in es", async () => {
  const ergebnis = await werkzeugeDerSitzung().get("get_agent_status")({ language: "es" });
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  assert.equal(
    ergebnis.structuredContent.permissions,
    uebersetzung("es", BERECHTIGUNG.en),
    "der Berechtigungssatz ist die es-Uebersetzung des englischen Satzes",
  );
  assert.ok(anfragenMitSatz(BERECHTIGUNG.en).every(({ sprache }) => sprache === "es"), "uebersetzt wird nach es");
  assert.equal(ergebnis._meta?.["hermes/locale"], "es", "das Widget zeigt die Sprache der Anfrage");
  assert.ok(ergebnis._meta?.[BESCHRIFTUNGEN], "das Widget bekommt die es-Beschriftungen");
});

test("Kriterium 5: scheitert die Uebersetzung, stehen englischer Berechtigungssatz und englische Beschriftungen da, ohne Fehler", async () => {
  modell.scheitern();
  const ergebnis = await werkzeugeDerSitzung().get("get_agent_status")({ language: "it" });
  assert.notEqual(ergebnis.isError, true, `kein Fehler, wenn die Uebersetzung scheitert: ${JSON.stringify(ergebnis)}`);
  assert.equal(ergebnis.structuredContent.permissions, BERECHTIGUNG.en, "der englische Berechtigungssatz steht da");
  assert.equal(ergebnis._meta?.[BESCHRIFTUNGEN], undefined, "ohne Uebersetzung kein hermes/labels, die Karte zeigt Englisch");
});

const FEHLGESCHLAGEN = Object.freeze({
  status: "failed",
  transcript: [],
  summary: null,
  objectiveAchieved: "unclear",
  failureReason: "not-placed:start-403",
  result: null,
});
const AUSWERTUNG_OFFEN = Object.freeze({
  status: "completed",
  auswertung: "offen",
  transcript: [],
  summary: null,
  objectiveAchieved: "unclear",
  failureReason: null,
  result: null,
});

async function zusammenfassungen(anruf, sitzungssprache) {
  antworten.anruf = { ...anruf, startedAt: BEGINN };
  const werkzeuge = werkzeugeDerSitzung(sitzungssprache);
  const ereignis = await werkzeuge.get("await_call_event")({ call_id: CALL_ID, after_event_id: undefined });
  const ergebnis = await werkzeuge.get("get_call_result")({ call_id: CALL_ID, language: "en" });
  return { warten: ereignis.structuredContent, ergebnis: ergebnis.structuredContent };
}

const RUECKFRAGE_FAELLE = [
  { name: "fehlgeschlagener fr-Anruf in einer de-Sitzung", anruf: { ...FEHLGESCHLAGEN, language: "fr" }, sitzung: "de", wartet: false },
  { name: "fr-Anruf ohne Zusammenfassung in einer de-Sitzung", anruf: { ...AUSWERTUNG_OFFEN, language: "fr" }, sitzung: "de", wartet: true },
  { name: "fehlgeschlagener Anruf ohne Sprache in einer fr-Sitzung", anruf: FEHLGESCHLAGEN, sitzung: "fr", wartet: false },
  { name: "Anruf ohne Sprache und ohne Zusammenfassung in einer fr-Sitzung", anruf: AUSWERTUNG_OFFEN, sitzung: "fr", wartet: true },
];

for (const fall of RUECKFRAGE_FAELLE) {
  test(`Kriterium 9 (${fall.name}): await_call_event liefert wie get_call_result Kennwoerter statt eines Satzes`, async () => {
    const { warten, ergebnis } = await zusammenfassungen(fall.anruf, fall.sitzung);
    assert.equal(warten.result_summary, null, "await_call_event liefert keinen Satz");
    assert.equal(ergebnis.result_summary, null, "get_call_result liefert keinen Satz");
    assert.equal(warten.result_pending, fall.wartet, "await_call_event meldet result_pending");
    assert.equal(ergebnis.result_pending, fall.wartet, "get_call_result meldet dasselbe result_pending");
  });
}

test("Kriterium 9: fr- und deutscher Anruf bekommen bei await_call_event dasselbe Kennwort, unabhaengig von der Sitzung", async () => {
  const franzoesisch = await zusammenfassungen({ ...FEHLGESCHLAGEN, language: "fr" }, "de");
  const ohneSprache = await zusammenfassungen(FEHLGESCHLAGEN, "fr");
  assert.equal(franzoesisch.warten.failure_reason, "not-placed", "der fr-Anruf traegt das Kennwort des Fehlschlags");
  assert.equal(ohneSprache.warten.failure_reason, franzoesisch.warten.failure_reason, "Anrufsprache und Sitzung aendern das Kennwort nicht");
  assert.equal(franzoesisch.warten.result_summary, ohneSprache.warten.result_summary, "kein Satz in einer Sprache");
});

for (const sitzungssprache of ["de", "fr"]) {
  test(`Kriterium 9: check_inbox nennt at in einer ${sitzungssprache}-Sitzung im englischen Datumsformat`, async () => {
    const ergebnis = await werkzeugeDerSitzung(sitzungssprache).get("check_inbox")({});
    assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
    const [eintrag] = ergebnis.structuredContent.entries;
    assert.equal(eintrag.at, new Intl.DateTimeFormat(ENGLISCHES_DATUMSFORMAT, DATUM_EN).format(Date.parse(BEGINN)), "at steht im englischen Datumsformat");
  });
}
