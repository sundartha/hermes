import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ANTHROPIC_SCHLUESSEL_BEISPIEL } from "./erfundene-geheimnisse.js";
import { kindUmgebung } from "./kind-umgebung.mjs";
import { skriptLauf } from "./skript-lauf.js";
import { BASE_ENV } from "../helpers.js";
import { sprachcodeDerAnweisung } from "../helpers/sprachcode-der-anweisung.js";
import { STATUSFELDER } from "../helpers/statusfelder.js";
import { BESCHRIFTUNGEN, mitBeschriftungsServer, pruefeBeschriftungen } from "../helpers/beschriftungen-server.js";
import { platzhalterIn, starteUebersetzungsmodell } from "../helpers/uebersetzungsmodell-attrappe.js";

const HTTP_OK = 200;
const SITZUNGSSPRACHE = "de";
const WIDGETS_OHNE_ANRUF = ["get_agent_status", "get_agent_number", "list_calls"];
const WIDGETS_IN_SITZUNGSSPRACHE = ["get_agent_status", "get_agent_number"];
const SCHLUESSEL_DES_STATUS_WIDGETS = Object.freeze(["Hermes · Call", "{n} calls", "Hermes is calling {name}."]);

const gefragteSprache = (modell, nummer) => sprachcodeDerAnweisung(modell.systemanweisung(nummer));

async function widgetsOhneAnruf(werkzeug, modell, wo) {
  const ergebnisse = [];
  for (const name of WIDGETS_OHNE_ANRUF) {
    ergebnisse.push(pruefeBeschriftungen(await werkzeug(name, { language: SITZUNGSSPRACHE }), modell, `${wo}: ${name}`));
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

const STAND_OHNE_ANRUF = Object.freeze({
  agent: { number: "+4915110000095", status: "active", owner: "Kunde" },
  usage: { calls: 0 },
  settings: {},
  calls: [],
  ...STATUSFELDER,
});

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SITZUNG_IM_KIND = path.join("test", "helpers", "widget-sitzung-kind.mjs");
const ZEITGRENZE_MS = 120_000;

async function mitGatewayAttrappe(lauf) {
  const gateway = http.createServer((_anfrage, antwort) => {
    antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
    antwort.end(JSON.stringify(STAND_OHNE_ANRUF));
  });
  await new Promise((bereit) => gateway.listen(0, "127.0.0.1", bereit));
  try {
    return await lauf(`http://127.0.0.1:${String(gateway.address().port)}`);
  } finally {
    await new Promise((fertig) => gateway.close(fertig));
  }
}

async function sitzungenInEinemProzess(sitzungen, umgebung) {
  const { status, stdout, stderr } = await skriptLauf("widget-sitzung-kind.mjs", [process.execPath, SITZUNG_IM_KIND], {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, ...umgebung, WIDGET_SITZUNGEN: JSON.stringify(sitzungen) }),
  });
  assert.equal(status, 0, `der Prozess mit den MCP-Sitzungen endet ohne Fehler: ${stderr}`);
  const zeilen = stdout.trim().split("\n");
  return JSON.parse(zeilen.at(-1));
}

test("Kriterium 14: in einer en-Sitzung wird das Modell fuer Agentenstatus und Nummer nie gefragt und kein hermes/labels geliefert, in einer de-Sitzung desselben Prozesses schon", { timeout: ZEITGRENZE_MS }, async () => {
  const modell = await starteUebersetzungsmodell();
  try {
    await mitGatewayAttrappe(async (gatewayUrl) => {
      const umgebung = { ANTHROPIC_BASE_URL: modell.url, ANTHROPIC_API_KEY: ANTHROPIC_SCHLUESSEL_BEISPIEL, GATEWAY_URL: gatewayUrl };
      const englisch = await sitzungenInEinemProzess([{ language: "en", werkzeuge: WIDGETS_IN_SITZUNGSSPRACHE }], umgebung);
      for (const { name, ergebnis } of englisch) {
        assert.notEqual(ergebnis.isError, true, `en-Sitzung: ${name}: ${JSON.stringify(ergebnis)}`);
        assert.equal(ergebnis._meta?.[BESCHRIFTUNGEN], undefined, `en-Sitzung: ${name} liefert kein hermes/labels`);
      }
      assert.equal(modell.anfragen(), 0, "in einer en-Sitzung wird das Modell nie gefragt");

      const [, deutsch] = await sitzungenInEinemProzess(
        [
          { language: "en", werkzeuge: ["get_agent_status"] },
          { language: SITZUNGSSPRACHE, werkzeuge: ["get_agent_status"] },
        ],
        umgebung,
      );
      const { ergebnis } = deutsch;
      assert.notEqual(ergebnis.isError, true, `de-Sitzung im selben Prozess: ${JSON.stringify(ergebnis)}`);
      const beschriftungen = ergebnis._meta?.[BESCHRIFTUNGEN];
      assert.ok(
        beschriftungen !== null && typeof beschriftungen === "object",
        `de-Sitzung im selben Prozess: get_agent_status traegt ${BESCHRIFTUNGEN}: ${JSON.stringify(ergebnis._meta)}`,
      );
      for (const schluessel of SCHLUESSEL_DES_STATUS_WIDGETS) {
        const wert = beschriftungen[schluessel];
        assert.ok(typeof wert === "string" && wert.trim() !== "", `de-Sitzung im selben Prozess: Beschriftung fuer "${schluessel}" fehlt`);
        assert.deepEqual(platzhalterIn(wert), platzhalterIn(schluessel), `de-Sitzung: "${wert}" behaelt die Platzhalter von "${schluessel}"`);
      }
      assert.equal(modell.anfragen(), 1, "die de-Sitzung fragt das Modell genau einmal, die en-Sitzung davor nicht");
    });
  } finally {
    await modell.close();
  }
});
