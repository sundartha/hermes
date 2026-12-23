import assert from "node:assert/strict";
import { test } from "node:test";

import { bausteinPruefung, karteAus } from "../../tools/bausteine.mjs";
import { echteKarte } from "../helpers/bausteinkarte.js";

const MCP = "mcp";
const EINGANG = "src/mcp/eingang.ts";
const WIDGET_DATEI = "src/ui/registry.ts";
const FRUEHERER_BAUSTEIN = "oberflaeche";
const DATEI_DER_ABRECHNUNG = "src/billing/contract-end-cleanup.ts";

const roh = echteKarte();
const karte = karteAus(roh);

function eingangsBefundeOhneSchichtfolge(nach) {
  return bausteinPruefung(karte, { dateien: [], importe: [{ von: DATEI_DER_ABRECHNUNG, nach }] }).eingaenge;
}

test(`MCP-Eingang: der Baustein mcp hat in der echten Karte genau den einen Eingang ${EINGANG}`, () => {
  const mcp = roh.bausteine.find((eintrag) => eintrag.baustein === MCP);
  assert.deepEqual(mcp?.eingaenge, [EINGANG]);
});

test("MCP-Eingang: die Widgets sind kein eigener Baustein mehr, oberflaeche steht weder in bausteine noch in schichten", () => {
  assert.ok(!roh.bausteine.some((eintrag) => eintrag.baustein === FRUEHERER_BAUSTEIN), `${FRUEHERER_BAUSTEIN} steht noch in bausteine`);
  assert.ok(!roh.schichten.flat().includes(FRUEHERER_BAUSTEIN), `${FRUEHERER_BAUSTEIN} steht noch in schichten`);
});

test(`MCP-Eingang: importiert die Abrechnung ${WIDGET_DATEI}, meldet die Prüfung genau einen Eingangs-Befund mit ${EINGANG} als Weg`, () => {
  const befunde = eingangsBefundeOhneSchichtfolge(WIDGET_DATEI);
  assert.equal(befunde.length, 1, `erwartet genau einen Eingangs-Befund, bekommen: ${JSON.stringify(befunde)}`);
  assert.ok(befunde[0].includes(`${WIDGET_DATEI} ist kein Eingang von ${MCP}`), befunde[0]);
  assert.ok(befunde[0].includes(EINGANG), `Der Befund nennt ${EINGANG} als Weg: ${befunde[0]}`);
});

test(`MCP-Eingang: ein Import von ${EINGANG} aus der Abrechnung ist kein Eingangs-Befund`, () => {
  assert.deepEqual(eingangsBefundeOhneSchichtfolge(EINGANG), []);
});
