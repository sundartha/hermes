import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { bausteinPruefung, karteAus } from "../../tools/bausteine.mjs";
import { echteKarte } from "../helpers/bausteinkarte.js";

const MCP = "mcp";
const EINGANG = "src/mcp/eingang.ts";
const WIDGET_DATEI = "src/ui/registry.ts";
const FRUEHERER_BAUSTEIN = "oberflaeche";
const DATEI_DER_ABRECHNUNG = "src/billing/contract-end-cleanup.ts";
const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const UMGEZOGEN = [
  ...["mcp-tools", "mcp-server-info", "mcp-rate-limit", "mcp-no-tenant", "mcp-security-schemes"].map((name) => ({ frueher: `src/${name}`, heute: `src/mcp/${name}` })),
  ...["mcp", "intern-probe-mcp"].map((name) => ({ frueher: `src/routes/${name}`, heute: `src/mcp/routen/${name}` })),
];
const ENDUNGEN = [".js", ".ts"];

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

test("MCP-Eingang: die MCP-Dateien liegen unter src/mcp/, ihre Routen unter src/mcp/routen/, am früheren Ort liegt auch keine Weiterleitung", () => {
  const vorhanden = (stamm) => ENDUNGEN.some((endung) => existsSync(join(WURZEL, stamm + endung)));
  const fehlen = UMGEZOGEN.map(({ heute }) => heute).filter((stamm) => !vorhanden(stamm));
  assert.deepEqual(fehlen, [], `diese Dateien fehlen am neuen Ort: ${fehlen.join(", ")}`);
  const uebrig = UMGEZOGEN.map(({ frueher }) => frueher).filter(vorhanden);
  assert.deepEqual(uebrig, [], `diese Dateien liegen noch am früheren Ort: ${uebrig.join(", ")}`);
});
