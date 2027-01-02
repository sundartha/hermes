import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { z } from "zod";

import { ANTHROPIC_SCHLUESSEL_BEISPIEL } from "./erfundene-geheimnisse.js";
import { seedCall, stdioServerTransport } from "../helpers.js";
import {
  BESCHRIFTUNGEN,
  GEGENSTELLE,
  MANDANT,
  MANDANT_OHNE_FREIGABE,
  anrufBeenden,
  beendeterAnruf,
  mitBeschriftungsServer,
  ohneBeschriftungen,
  pruefeBeschriftungen,
} from "../helpers/beschriftungen-server.js";
import { sprachcodeDerAnweisung } from "../helpers/sprachcode-der-anweisung.js";
import { starteUebersetzungsmodell } from "../helpers/uebersetzungsmodell-attrappe.js";
import { STATUSFELDER } from "../helpers/statusfelder.js";

const SPRACHE = "hermes/locale";
const HTTP_OK = 200;
const ZEITGRENZE_MS = 180_000;
const LESE_WERKZEUGE = ["get_call_status", "get_call_result", "list_calls", "get_agent_status", "get_agent_number"];
const OHNE_SPRACHFELD = ["cancel_call", "answer_consult", "list_action_items"];
const FORMFALSCHE_CODES = ["x!", "", "de_DE"];
const BERECHTIGUNG_NEUES_KONTO = Object.freeze({
  de: "Darf Zusammenfassungen weitergeben",
  en: "May share summaries",
  fr: "Peut partager les résumés",
});
const BERECHTIGUNG_OHNE_FREIGABEN_FR = "Ne partage aucune donnée";
const ANY = z.object({}).passthrough();

const DEUTSCHER_ANRUF = beendeterAnruf({ id: "call_sprache_de", language: "de" });
const NEUESTER_ANRUF_EN = seedCall({
  id: "call_sprache_neuester_en",
  tenantId: MANDANT.id,
  to: GEGENSTELLE,
  language: "en",
  status: "completed",
  startedAt: "2026-12-12T09:00:00.000Z",
  answeredAt: "2026-12-12T09:00:00.000Z",
  endedAt: "2026-12-12T09:01:00.000Z",
  summary: null,
});

const argumenteFuer = (name, language) => {
  const mitSprache = language === undefined ? {} : { language };
  return name === "get_call_status" || name === "get_call_result" ? { call_id: DEUTSCHER_ANRUF.id, ...mitSprache } : mitSprache;
};

const gefragteSprachen = (modell) =>
  Array.from({ length: modell.anfragen() }, (_, index) => sprachcodeDerAnweisung(modell.systemanweisung(index + 1)));

async function ohneUebersetzung(modell, lauf) {
  const vorher = modell.anfragen();
  const ergebnis = await lauf();
  assert.equal(modell.anfragen(), vorher, "es wird keine Uebersetzung beim Modell angefragt");
  return ergebnis;
}

async function pruefeAbgelehnt(werkzeug, modell) {
  for (const name of LESE_WERKZEUGE) {
    const ohne = await ohneUebersetzung(modell, () => werkzeug(name, argumenteFuer(name, undefined)));
    assert.equal(ohne.isError, true, `${name} ohne language wird mit einem Schemafehler abgelehnt: ${JSON.stringify(ohne)}`);
    for (const code of FORMFALSCHE_CODES) {
      const formfalsch = await ohneUebersetzung(modell, () => werkzeug(name, argumenteFuer(name, code)));
      assert.equal(formfalsch.isError, true, `${name} mit language ${JSON.stringify(code)} wird abgelehnt: ${JSON.stringify(formfalsch)}`);
    }
  }
}

async function pruefeAnrufInAndererSprache(werkzeug, modell) {
  for (const name of ["get_call_result", "get_call_status"]) {
    const spanisch = await werkzeug(name, argumenteFuer(name, "es"));
    pruefeBeschriftungen(spanisch, modell, `${name} es fuer einen de-Anruf`);
    assert.equal(spanisch._meta?.[SPRACHE], "es", `${name}: die Anzeigesprache ist die der Anfrage (es), nicht die des Anrufs (de)`);
    const englisch = await ohneUebersetzung(modell, () => werkzeug(name, argumenteFuer(name, "en")));
    assert.notEqual(englisch.isError, true, JSON.stringify(englisch));
    assert.equal(englisch._meta?.[SPRACHE], "en", `${name}: die Anzeigesprache ist en, wie angefragt`);
    assert.ok(ohneBeschriftungen(englisch), `${name} mit en liefert kein ${BESCHRIFTUNGEN}`);
  }
  assert.ok(gefragteSprachen(modell).includes("es"), "die Beschriftungen werden in es erzeugt");
  assert.ok(!gefragteSprachen(modell).includes("de"), "die Sprache des Anrufs (de) wird nicht uebersetzt");
}

async function pruefeAnrufliste(werkzeugFuer, modell) {
  const mitAnrufen = await werkzeugFuer(MANDANT.sub)("list_calls", { language: "de" });
  assert.notEqual(mitAnrufen.isError, true, JSON.stringify(mitAnrufen));
  const [neuester] = mitAnrufen.structuredContent?.calls ?? [];
  assert.equal(neuester?.id, NEUESTER_ANRUF_EN.id, "der erste Eintrag der Liste ist der englische Anruf");
  assert.equal(mitAnrufen._meta?.[SPRACHE], "de", "list_calls zeigt die Sprache der Anfrage (de), nicht die des neuesten Anrufs (en)");
  pruefeBeschriftungen(mitAnrufen, modell, "list_calls de");

  const leer = werkzeugFuer(MANDANT_OHNE_FREIGABE.sub);
  for (const sprache of ["de", "fr"]) {
    const ergebnis = await leer("list_calls", { language: sprache });
    assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
    assert.deepEqual(ergebnis.structuredContent?.calls, [], "die Liste ist leer");
    assert.equal(ergebnis._meta?.[SPRACHE], sprache, `list_calls mit leerer Liste zeigt die Sprache der Anfrage (${sprache})`);
  }
}

async function pruefeStatusUndNummer(werkzeug, modell) {
  for (const name of ["get_agent_status", "get_agent_number"]) {
    const ergebnis = await werkzeug(name, { language: "fr" });
    pruefeBeschriftungen(ergebnis, modell, `${name} fr`);
    assert.equal(ergebnis._meta?.[SPRACHE], "fr", `${name} zeigt die Sprache der Anfrage (fr)`);
  }
  for (const sprache of ["de", "en", "fr"]) {
    const status = await werkzeug("get_agent_status", { language: sprache });
    assert.equal(
      status.structuredContent?.permissions,
      BERECHTIGUNG_NEUES_KONTO[sprache],
      `der Berechtigungssatz steht in der Sprache der Anfrage (${sprache})`,
    );
  }
}

async function pruefeRegionalcode(t, { lage, werkzeug }) {
  for (const name of LESE_WERKZEUGE) {
    const regional = await werkzeug(name, argumenteFuer(name, "de-AT"));
    assert.notEqual(regional.isError, true, JSON.stringify(regional));
    assert.equal(regional._meta?.[SPRACHE], "de", `${name} mit de-AT zeigt die Hauptsprache de`);
  }
  const angelegt = await werkzeug("place_call", {
    to: "+4915112343199",
    objective: "Termin vereinbaren",
    opening_sentence: "Es geht um einen Termin.",
    language: "de-AT",
  });
  assert.notEqual(angelegt.isError, true, JSON.stringify(angelegt));
  assert.equal(angelegt._meta?.[SPRACHE], "de", "place_call mit de-AT zeigt die Hauptsprache de");
  await anrufBeenden(t, lage.srv, angelegt.structuredContent.call_id);
}

async function pruefeErfundenenCode(werkzeug, modell) {
  for (const name of LESE_WERKZEUGE) {
    const erfunden = await ohneUebersetzung(modell, () => werkzeug(name, argumenteFuer(name, "qaa")));
    assert.notEqual(erfunden.isError, true, `${name} mit qaa antwortet ohne Fehler: ${JSON.stringify(erfunden)}`);
    assert.ok(ohneBeschriftungen(erfunden), `${name} mit qaa liefert kein ${BESCHRIFTUNGEN}`);
  }
}

async function pruefeUnbekanntenAnruf(werkzeug, modell) {
  const unbekannt = await ohneUebersetzung(modell, () => werkzeug("get_call_status", { call_id: "call_gibt_es_nicht", language: "it" }));
  assert.equal(unbekannt.isError, true, "ein unbekannter Anruf wird abgelehnt");
}

test("Lese-Werkzeuge ueber /mcp: language ist Pflicht, und die Anzeige folgt der Sprache der Anfrage statt Anruf, Sitzung oder neuestem Anruf", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitBeschriftungsServer([NEUESTER_ANRUF_EN, DEUTSCHER_ANRUF], async (umgebung) => {
    const { werkzeug, werkzeugFuer, modell } = umgebung;
    await t.test("Kriterium 1 und 7: ohne language oder mit formfalschem Code lehnen alle fuenf ab, ohne Uebersetzung", () => pruefeAbgelehnt(werkzeug, modell));
    await t.test("Kriterium 2: ein de-Anruf, abgefragt auf es und en, zeigt die Sprache der Anfrage", () => pruefeAnrufInAndererSprache(werkzeug, modell));
    await t.test("Kriterium 3: list_calls folgt der Anfrage, nicht dem neuesten Anruf, auch bei leerer Liste", () => pruefeAnrufliste(werkzeugFuer, modell));
    await t.test("Kriterium 4 und 5: Status und Nummer auf fr, Berechtigungssatz in de, en und fr", () => pruefeStatusUndNummer(werkzeug, modell));
    await t.test("Kriterium 7: der Regionalcode de-AT zeigt bei jedem Werkzeug die Hauptsprache de", (unter) => pruefeRegionalcode(unter, umgebung));
    await t.test("Kriterium 8: der erfundene Code qaa bekommt eine Antwort ohne Beschriftungen, ohne Uebersetzung", () => pruefeErfundenenCode(werkzeug, modell));
    await t.test("Kriterium 8: ein unbekannter Anruf wird abgelehnt, ohne Uebersetzung", () => pruefeUnbekanntenAnruf(werkzeug, modell));
  });
});

const STAND = Object.freeze({
  agent: { number: "+4915110000095", status: "active", owner: "Kunde" },
  usage: { calls: 0 },
  settings: {},
  calls: [],
  ...STATUSFELDER,
});

async function mitStdioClient(lauf) {
  const modell = await starteUebersetzungsmodell();
  const gateway = http.createServer((_anfrage, antwort) => {
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    antwort.end(JSON.stringify(STAND));
  });
  await new Promise((bereit) => gateway.listen(0, "127.0.0.1", bereit));
  const { transport, stderr } = stdioServerTransport({
    MCP_UI_ENABLED: "true",
    GATEWAY_URL: `http://127.0.0.1:${String(gateway.address().port)}`,
    ANTHROPIC_BASE_URL: modell.url,
    ANTHROPIC_API_KEY: ANTHROPIC_SCHLUESSEL_BEISPIEL,
  });
  const client = new Client({ name: "sprache-der-anfrage", version: "0.0.0" }, { capabilities: {} });
  try {
    await client.connect(transport);
    await lauf({ client, modell, stderr: () => stderr.text });
  } finally {
    await client.close();
    gateway.closeAllConnections();
    await new Promise((fertig) => gateway.close(fertig));
    await modell.close();
  }
}

const rufe = (client, name, args) => client.request({ method: "tools/call", params: { name, arguments: args } }, ANY);

function pruefeWerkzeugliste(werkzeuge) {
  const schemaVon = new Map(werkzeuge.map((werkzeug) => [werkzeug.name, werkzeug.inputSchema ?? {}]));
  for (const name of LESE_WERKZEUGE) {
    const { required = [], properties = {} } = schemaVon.get(name) ?? {};
    assert.ok(required.includes("language"), `${name}: language steht in required`);
    const { type, minLength } = properties.language;
    assert.deepEqual({ type, minLength }, { type: "string", minLength: 1 }, `${name}: language ist ein nicht leerer Text`);
  }
  for (const name of OHNE_SPRACHFELD.filter((werkzeug) => schemaVon.has(werkzeug))) {
    const { properties = {} } = schemaVon.get(name);
    assert.equal(properties.language, undefined, `${name} bekommt kein Feld language`);
  }
}

async function pruefeAblehnungUeberStdio(client, modell) {
  for (const name of ["get_agent_status", "get_agent_number", "list_calls"]) {
    const ohne = await ohneUebersetzung(modell, () => rufe(client, name, {}));
    assert.equal(ohne.isError, true, `${name} ohne language wird ueber stdio abgelehnt: ${JSON.stringify(ohne)}`);
  }
}

async function pruefeFranzoesischUeberStdio({ client, modell, stderr }) {
  for (const name of ["get_agent_status", "get_agent_number"]) {
    const ergebnis = await rufe(client, name, { language: "fr" });
    assert.notEqual(ergebnis.isError, true, `${name} fr ueber stdio (stderr: ${stderr()})`);
    assert.equal(ergebnis._meta?.[SPRACHE], "fr", `${name} ueber stdio zeigt die Sprache der Anfrage (fr)`);
    pruefeBeschriftungen(ergebnis, modell, `${name} fr ueber stdio`);
  }
  const status = await rufe(client, "get_agent_status", { language: "fr" });
  assert.equal(status.structuredContent?.permissions, BERECHTIGUNG_OHNE_FREIGABEN_FR, "der Berechtigungssatz steht ueber stdio in fr");
}

async function pruefeZweiteAbfrageUeberStdio({ client, modell }) {
  const erste = await rufe(client, "get_agent_number", { language: "es" });
  const beschriftungen = pruefeBeschriftungen(erste, modell, "erste Abfrage auf es ueber stdio");
  const zweite = await ohneUebersetzung(modell, () => rufe(client, "get_agent_number", { language: "es" }));
  assert.deepEqual(zweite._meta?.[BESCHRIFTUNGEN], beschriftungen, "die zweite Abfrage zeigt dieselben spanischen Beschriftungen");
}

test("Lese-Werkzeuge ueber stdio: language ist Pflicht, und Status und Nummer folgen der Sprache der Anfrage", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitStdioClient(async (umgebung) => {
    const { client, modell } = umgebung;
    await t.test("tools/list verlangt language bei allen fuenf Lese-Werkzeugen und bei keinem anderen", async () =>
      pruefeWerkzeugliste((await client.request({ method: "tools/list" }, ANY)).tools),
    );
    await t.test("ohne language wird der Aufruf abgelehnt, ohne Uebersetzung", () => pruefeAblehnungUeberStdio(client, modell));
    await t.test("auf fr angefragt zeigen Status und Nummer fr", () => pruefeFranzoesischUeberStdio(umgebung));
    await t.test("wer ein zweites Mal auf es fragt, bekommt dieselben Texte, ohne dass sie noch einmal uebersetzt werden", () => pruefeZweiteAbfrageUeberStdio(umgebung));
  });
});
