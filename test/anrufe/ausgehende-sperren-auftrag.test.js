import { test } from "node:test";
import assert from "node:assert/strict";
import { seedState, mcpPost, toolCall, readToolResult } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import {
  HTTP_OK,
  HTTP_BAD_REQUEST,
  ZIEL,
  AT_ZIEL,
  TARIFE,
  BASIS_ENV,
  aufbau,
  mitServer,
  rufe,
  anrufeVon,
  reserveVon,
} from "../helpers/ausgehende-sperren.js";

const ELEVENLABS_ANRUFE_JE_SERVER = 4;

test("3395-R4: Tarif, Reserve und Hoechstdauer - Inlandstarif nur bei gleicher Vorwahl, Dauer nie ueber der Notbremse", async () => {
  const faelle = [
    { name: "inland", nr: "+4930111222333", to: ZIEL, reserve: 40, dauer: 360, tenant: kontingentSaat() },
    { name: "ausland", nr: "+4930111222333", to: AT_ZIEL, reserve: 60, dauer: 240, tenant: kontingentSaat() },
    { name: "andereVorwahl", nr: "+4930111222333", to: "+33612345678", reserve: 60, dauer: 240, tenant: kontingentSaat() },
    { name: "franzoesisch", nr: "+33123456789", to: "+33612345678", reserve: 40, dauer: 360, tenant: kontingentSaat() },
    { name: "plattform", nr: "+15005550006", to: ZIEL, reserve: 60, dauer: 240, tenant: kontingentSaat() },
    { name: "plattformAusland", nr: "+15005550006", to: AT_ZIEL, reserve: 60, dauer: 240, tenant: kontingentSaat() },
  ];
  for (let von = 0; von < faelle.length; von += ELEVENLABS_ANRUFE_JE_SERVER) {
    const gruppe = faelle.slice(von, von + ELEVENLABS_ANRUFE_JE_SERVER);
    const budgets = gruppe.map(({ name }) => ({ tenantId: `t-${name}`, budgetCents: 100, hardCapCents: 100 }));
    await mitServer({ seed: aufbau(gruppe, { budgets }), env: { ...TARIFE, DEFAULT_TENANT_BUDGET_CENTS: "100" } }, async (srv) => {
      for (const { name, to } of gruppe) {
        const antwort = await rufe(srv, name, { to });
        assert.equal(antwort.status, HTTP_OK, `${name}: ${JSON.stringify(antwort.body)}`);
      }
      for (const { name, reserve, dauer } of gruppe) {
        const [anruf] = await anrufeVon(srv, name);
        assert.equal(await reserveVon(srv, anruf), reserve, `${name}: Reserve`);
        assert.equal(anruf.maxDurationS, dauer, `${name}: Hoechstdauer`);
      }
    });
  }
});

test("3395-R4: Texte und Auftrag - Laengengrenzen und Typ werden vor dem Anruf geprueft", async () => {
  await mitServer({ seed: aufbau([{ name: "a", tenant: kontingentSaat() }]), env: { PER_TARGET_CALL_CAP: "100", MAX_CALLS_PER_HOUR: "100" } }, async (srv) => {
    const zuLang = [
      [{ objective: "x".repeat(501) }, { error: "too_long", field: "objective", max: 500 }],
      [{ briefing: "x".repeat(5001) }, { error: "too_long", field: "briefing", max: 5000 }],
      [{ constraints: "x".repeat(2001) }, { error: "too_long", field: "constraints", max: 2000 }],
      [{ briefing: 123 }, { error: "not_a_string", field: "briefing" }],
      [{ constraints: ["a"] }, { error: "not_a_string", field: "constraints" }],
    ];
    for (const [koerper, fehler] of zuLang) {
      const antwort = await rufe(srv, "a", koerper);
      assert.equal(antwort.status, HTTP_BAD_REQUEST, JSON.stringify(fehler));
      assert.deepEqual(antwort.body, fehler, `der Eingabefehler ist Kennung mit Feld: ${JSON.stringify(fehler)}`);
    }
    assert.deepEqual(await anrufeVon(srv, "a"), []);
    const grenze = { objective: "x".repeat(500), briefing: "y".repeat(5000), constraints: "z".repeat(2000) };
    assert.equal((await rufe(srv, "a", grenze)).status, HTTP_OK);
  });
});

const deutschSeed = () =>
  seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel" }] });

test("3395-R4: place_call ueber MCP - Betreiber-Sperre und gesperrte Nummer nennen den Grund, kein Anruf entsteht", async () => {
  const env = { ...BASIS_ENV, MULTI_TENANT: "false", OUTBOUND_FROZEN: "true" };
  const frozen = await starteHermesAufPglite({ env, seed: deutschSeed() });
  try {
    const ergebnis = await readToolResult(
      await mcpPost(`${frozen.localUrl}/mcp`, null, toolCall("place_call", { to: ZIEL, objective: "Termin", opening_sentence: "Es geht um Folgendes: Termin.", language: "de" })),
    );
    assert.equal(ergebnis.isError, true);
    assert.equal(
      ergebnis.content[0].text,
      "Outbound calls are temporarily paused by the Hermes operator. No call was placed. Please try again later.",
      "der Pausentext an die KI ist auch bei deutschem Auftrag englisch",
    );
    assert.deepEqual((await frozen.leseSpeicher()).calls, []);
  } finally {
    await frozen.stop();
  }
  const offen = await starteHermesAufPglite({
    env: { ...BASIS_ENV, ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]), MULTI_TENANT: "false" },
    seed: deutschSeed(),
  });
  try {
    const mcp = async (to) =>
      readToolResult(await mcpPost(`${offen.localUrl}/mcp`, null, toolCall("place_call", { to, objective: "Termin", opening_sentence: "Es geht um Folgendes: Termin.", language: "de" })));
    const gesperrt = await mcp("+4990012345678");
    assert.equal(gesperrt.isError, true);
    assert.equal(
      gesperrt.content[0].text,
      "This number cannot be called (emergency, premium-rate or service number). No call was placed.",
      "der Sperrtext an die KI ist auch bei deutschem Auftrag englisch",
    );
    assert.deepEqual((await offen.leseSpeicher()).calls, []);
    const gestartet = await mcp(ZIEL);
    assert.notEqual(gestartet.isError, true, JSON.stringify(gestartet));
    assert.match(gestartet.structuredContent.call_id, /^call_/);
  } finally {
    await offen.stop();
  }
});
