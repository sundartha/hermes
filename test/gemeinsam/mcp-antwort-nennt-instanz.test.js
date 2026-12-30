import assert from "node:assert/strict";
import { after, test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { seedState, startIdp } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";

const KOPF = "x-hermes-instanz";
const INSTANZ = "srv-instanz-im-test";
const ANFRAGEN_JE_MINUTE = 2;
const ZU_GROSS_BYTES = 150_000;
const KUNDEN = ["a", "b", "c"];
const INITIALISIEREN = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" });

const idp = await startIdp();
const server = await starteHermesAufTestdatenbank({
  env: { MCP_AUTH: "oauth", OAUTH_ISSUER_URL: idp.issuer, RENDER_INSTANCE_ID: INSTANZ, RATE_LIMIT_PER_MIN: String(ANFRAGEN_JE_MINUTE) },
  seed: seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active" }, ...KUNDEN.map((name) => ({ id: `t_${name}`, status: "active", idpSubject: `sub-${name}` }))],
  }),
});
after(async () => {
  await server.stop();
  await idp.close();
});

async function sende({ methode = "POST", kunde, herkunft, koerper = INITIALISIEREN, von }) {
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", "x-forwarded-for": von };
  if (kunde) headers.authorization = `Bearer ${await idp.sign({ sub: `sub-${kunde}` })}`;
  if (herkunft) headers.origin = herkunft;
  return abrufMitFrist(`${server.localUrl}/mcp`, { method: methode, headers, ...(methode === "POST" && { body: koerper }) });
}

async function pruefeInstanz(antwort, status) {
  assert.equal(antwort.status, status);
  const { instanz } = await (await abrufMitFrist(`${server.localUrl}/healthz`)).json();
  assert.equal(instanz, INSTANZ);
  assert.equal(antwort.headers.get(KOPF), instanz, `die Antwort ${status} auf /mcp nennt im Kopf ${KOPF} dieselbe Instanz wie /healthz`);
}

const ANTWORTEN = [
  ["eine beantwortete Anfrage", { kunde: "a", von: "203.0.113.21" }, 200],
  ["eine Anfrage ohne Anmeldung", { von: "203.0.113.22" }, 401],
  ["eine Anfrage von fremder Herkunft", { kunde: "a", herkunft: "https://fremd.example.invalid", von: "203.0.113.23" }, 403],
  ["ein GET", { methode: "GET", von: "203.0.113.24" }, 405],
  ["ein zu grosser Koerper", { kunde: "b", koerper: JSON.stringify({ text: "x".repeat(ZU_GROSS_BYTES) }), von: "203.0.113.25" }, 413],
];

for (const [name, anfrage, status] of ANTWORTEN) {
  test(`MCP: ${name} (${status}) nennt die Instanz, die geantwortet hat`, async () => {
    await pruefeInstanz(await sende(anfrage), status);
  });
}

test("MCP: auch eine wegen zu vieler Anfragen abgewiesene Anfrage (429) nennt die Instanz", async () => {
  const anfrage = { kunde: "c", von: "203.0.113.26" };
  for (let nummer = 0; nummer < ANFRAGEN_JE_MINUTE; nummer += 1) assert.equal((await sende(anfrage)).status, 200);
  await pruefeInstanz(await sende(anfrage), 429);
});

test("Ausserhalb von /mcp nennt eine Antwort die Instanz nicht im Kopf", async () => {
  const antwort = await abrufMitFrist(`${server.localUrl}/healthz`);
  assert.equal(antwort.status, 200);
  assert.equal(antwort.headers.get(KOPF), null, `die Antwort auf /healthz traegt keinen Kopf ${KOPF}, er gehoert nur zu /mcp`);
});
