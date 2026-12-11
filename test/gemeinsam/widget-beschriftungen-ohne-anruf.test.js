import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { ANTHROPIC_SCHLUESSEL_BEISPIEL } from "./erfundene-geheimnisse.js";
import { BESCHRIFTUNGEN, mitBeschriftungsServer, ohneBeschriftungen, pruefeBeschriftungen } from "../helpers/beschriftungen-server.js";
import { ANTWORT, platzhalterIn, starteUebersetzungsmodell } from "../helpers/uebersetzungsmodell-attrappe.js";

const HTTP_OK = 200;
const SITZUNGSSPRACHE = "de";
const WIDGETS_OHNE_ANRUF = ["get_agent_status", "get_agent_number", "list_calls"];
const WIDGETS_IN_SITZUNGSSPRACHE = ["get_agent_status", "get_agent_number"];
const SCHLUESSEL_DES_STATUS_WIDGETS = Object.freeze(["Hermes · Call", "{n} calls", "Hermes is calling {name}."]);
const ZIEL_DES_SPANISCHEN_ANRUFS = "+4915112343101";

const gefragteSprache = (modell, nummer) => modell.systemanweisung(nummer).match(/BCP-47 code "([^"]+)"/)?.[1];

async function widgetsOhneAnruf(werkzeug, modell, wo) {
  const ergebnisse = [];
  for (const name of WIDGETS_OHNE_ANRUF) {
    ergebnisse.push(pruefeBeschriftungen(await werkzeug(name, {}), modell, `${wo}: ${name}`));
  }
  return ergebnisse;
}

test("Kriterium 14: in einer de-Sitzung liefern get_agent_status, get_agent_number und list_calls ohne Anruf die deutschen Beschriftungen, das Modell wird ueber alle drei genau einmal gefragt, nach einem Neustart auf demselben Speicher nicht wieder", async () => {
  await mitBeschriftungsServer([], async ({ modell, werkzeug, neustart }) => {
    const vorDemNeustart = await widgetsOhneAnruf(werkzeug, modell, "de-Sitzung");
    assert.equal(modell.anfragen(), 1, "die Beschriftungen der Sitzungssprache werden ueber alle drei Werkzeuge genau einmal erzeugt");
    assert.equal(gefragteSprache(modell, 1), SITZUNGSSPRACHE, "erzeugt wird in der Sitzungssprache des Servers (de)");
    for (const beschriftungen of vorDemNeustart.slice(1)) {
      assert.deepEqual(beschriftungen, vorDemNeustart[0], "alle drei Werkzeuge zeigen dieselben deutschen Beschriftungen");
    }

    await neustart();
    const nachDemNeustart = await widgetsOhneAnruf(werkzeug, modell, "de-Sitzung nach dem Neustart");
    assert.equal(modell.anfragen(), 1, "nach dem Neustart auf demselben Speicher wird das Modell nicht wieder gefragt");
    assert.deepEqual(nachDemNeustart[0], vorDemNeustart[0], "nach dem Neustart kommen dieselben gespeicherten Beschriftungen");
  });
});

test("Kriterium 11: get_call_status fuer eine unbekannte call_id in einer de-Sitzung mit gespeicherten Beschriftungen fragt das Modell nicht", async () => {
  await mitBeschriftungsServer([], async ({ modell, werkzeug }) => {
    pruefeBeschriftungen(await werkzeug("get_agent_status", {}), modell, "get_agent_status legt die deutschen Beschriftungen ab");
    const nachDerAblage = modell.anfragen();
    assert.equal(nachDerAblage, 1, "die deutschen Beschriftungen sind einmal erzeugt");

    const unbekannt = await werkzeug("get_call_status", { call_id: "call_gibt_es_nicht" });
    assert.equal(unbekannt.isError, true, `ein unbekannter Anruf wird abgelehnt: ${JSON.stringify(unbekannt)}`);
    assert.ok(ohneBeschriftungen(unbekannt), "die Ablehnung eines unbekannten Anrufs traegt keine Beschriftungen");
    assert.equal(modell.anfragen(), nachDerAblage, "der Abruf eines unbekannten Anrufs fragt das Modell nicht");
  });
});

test("Kriterium 11: scheitert die Erzeugung fuer einen Anruf in es, fragt der folgende get_call_status das Modell nicht ueber den Weg der Widgets ohne Anruf, insgesamt bleibt es bei einer Anfrage", async () => {
  await mitBeschriftungsServer([], async ({ modell, werkzeug }) => {
    modell.antworteMit(ANTWORT.FEHLER);
    const angelegt = await werkzeug("place_call", {
      to: ZIEL_DES_SPANISCHEN_ANRUFS,
      objective: "Termin vereinbaren",
      opening_sentence: "Es geht um einen Termin.",
      language: "es",
    });
    assert.notEqual(angelegt.isError, true, `der Anruf laeuft trotz gescheiterter Erzeugung: ${JSON.stringify(angelegt)}`);
    assert.ok(ohneBeschriftungen(angelegt), "place_call liefert nach dem Fehlschlag kein hermes/labels");
    assert.equal(modell.anfragen(), 1, "nach dem Anlegen wird das Modell einmal fuer es gefragt");

    modell.antworteMit(ANTWORT.GUELTIG);
    const status = await werkzeug("get_call_status", { call_id: angelegt.structuredContent.call_id });
    assert.notEqual(status.isError, true, JSON.stringify(status));
    assert.ok(ohneBeschriftungen(status), "get_call_status zeigt keine Beschriftungen einer anderen Sprache als der des Anrufs");
    assert.equal(modell.anfragen(), 1, "das Modell wird insgesamt nur einmal gefragt, auch nicht fuer die Sitzungssprache");
  });
});

const STAND_OHNE_ANRUF = Object.freeze({
  agent: { number: "+4915110000095", status: "active", owner: "Kunde" },
  usage: { calls: 0 },
  settings: {},
  calls: [],
});

async function mitGatewayAttrappe(lauf) {
  const gateway = http.createServer((_anfrage, antwort) => {
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    antwort.end(JSON.stringify(STAND_OHNE_ANRUF));
  });
  await new Promise((bereit) => gateway.listen(0, "127.0.0.1", bereit));
  const vorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${String(gateway.address().port)}`;
  try {
    return await lauf();
  } finally {
    if (vorher === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = vorher;
    await new Promise((fertig) => gateway.close(fertig));
  }
}

function werkzeugeDerSitzung(registerTools, language) {
  const handlers = new Map();
  registerTools(
    {
      registerTool: (name, _konfig, handler) => handlers.set(name, handler),
      registerResource() {},
    },
    { identity: null, scopedTenant: "t_beschriftung", uiHost: { enabled: true }, language },
  );
  return handlers;
}

test("Kriterium 14: in einer en-Sitzung wird das Modell fuer Agentenstatus und Nummer nie gefragt und kein hermes/labels geliefert, in einer de-Sitzung desselben Prozesses schon", async () => {
  const modell = await starteUebersetzungsmodell();
  process.env.ANTHROPIC_BASE_URL = modell.url;
  process.env.ANTHROPIC_API_KEY = ANTHROPIC_SCHLUESSEL_BEISPIEL;
  try {
    const { registerTools } = await import("../../src/mcp-tools.js");
    await mitGatewayAttrappe(async () => {
      const englisch = werkzeugeDerSitzung(registerTools, "en");
      for (const name of WIDGETS_IN_SITZUNGSSPRACHE) {
        const ergebnis = await englisch.get(name)({});
        assert.notEqual(ergebnis.isError, true, `en-Sitzung: ${name}: ${JSON.stringify(ergebnis)}`);
        assert.equal(ergebnis._meta?.[BESCHRIFTUNGEN], undefined, `en-Sitzung: ${name} liefert kein hermes/labels`);
      }
      assert.equal(modell.anfragen(), 0, "in einer en-Sitzung wird das Modell nie gefragt");

      const deutsch = werkzeugeDerSitzung(registerTools, SITZUNGSSPRACHE);
      const ergebnis = await deutsch.get("get_agent_status")({});
      assert.notEqual(ergebnis.isError, true, `de-Sitzung im selben Prozess: ${JSON.stringify(ergebnis)}`);
      const beschriftungen = ergebnis._meta?.[BESCHRIFTUNGEN];
      assert.ok(
        beschriftungen !== null && typeof beschriftungen === "object",
        `de-Sitzung im selben Prozess: get_agent_status traegt ${BESCHRIFTUNGEN}, gleich ob die deutschen Beschriftungen schon gespeichert waren: ${JSON.stringify(ergebnis._meta)}`,
      );
      for (const schluessel of SCHLUESSEL_DES_STATUS_WIDGETS) {
        const wert = beschriftungen[schluessel];
        assert.ok(typeof wert === "string" && wert.trim() !== "", `de-Sitzung im selben Prozess: Beschriftung fuer "${schluessel}" fehlt`);
        assert.deepEqual(platzhalterIn(wert), platzhalterIn(schluessel), `de-Sitzung: "${wert}" behaelt die Platzhalter von "${schluessel}"`);
      }
      assert.ok(modell.anfragen() <= 1, "die de-Sitzung fragt das Modell hoechstens einmal, und nur, wenn die deutschen Beschriftungen noch nicht gespeichert sind");
    });
  } finally {
    await modell.close();
  }
});
