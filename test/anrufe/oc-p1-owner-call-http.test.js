import { test } from "node:test";
import assert from "node:assert/strict";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { ohne } from "../gemeinsam/umgebung.mjs";

const OWN = "+491713920012";
const FOREIGN = "+491729999001";
const OTHER_TENANT = "t_fremd";
const HTTP_OK = 200;

const seed = seedState({
  tenants: [
    {
      id: BOOTSTRAP_TENANT_ID,
      status: "active",
      firstName: "Jonas",
      ownerName: "Jonas Beispiel",
      privateNumber: OWN,
    },
  ],
});

const BASE_CALL_ENV = {
  ALLOWED_COUNTRY_CODES: "+49",
  ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]),
};

const postCall = (url, body) =>
  abrufMitFrist(`${url}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ objective: "Test", opening_sentence: "Es geht um Folgendes: Test.", ...body }),
  });

async function callAndReadFlag({ env, to }) {
  const srv = await starteHermesAufPglite({ env: { ...BASE_CALL_ENV, ...env }, seed });
  try {
    const res = await postCall(srv.localUrl, { to });
    assert.equal(res.status, HTTP_OK);
    const json = await res.json();
    const call = (await srv.leseSpeicher()).calls.find((entry) => entry.id === json.callId);
    return { json, call, srv };
  } finally {
    await srv.stop();
  }
}

test("OC-P1-60: Schalter an, Tenant gepinnt, Ziel = eigene Nummer -> calleeIsOwner true", async () => {
  const { call } = await callAndReadFlag({
    env: { OWNER_SELF_CALL_ENABLED: "true", OWNER_SELF_CALL_TENANT_IDS: BOOTSTRAP_TENANT_ID },
    to: OWN,
  });
  assert.strictEqual(call.calleeIsOwner, true);
});

test("OC-P1-60b: nationale Schreibweise der eigenen Nummer -> calleeIsOwner true (Beleg: Praedikat liest ctx.to)", async () => {
  const { call } = await callAndReadFlag({
    env: { OWNER_SELF_CALL_ENABLED: "true", OWNER_SELF_CALL_TENANT_IDS: BOOTSTRAP_TENANT_ID },
    to: "01713920012",
  });
  assert.strictEqual(call.calleeIsOwner, true);
});

test("OC-P1-61: Schalter an, Tenant gepinnt, Ziel FREMD -> calleeIsOwner false", async () => {
  const { call } = await callAndReadFlag({
    env: { OWNER_SELF_CALL_ENABLED: "true", OWNER_SELF_CALL_TENANT_IDS: BOOTSTRAP_TENANT_ID },
    to: FOREIGN,
  });
  assert.strictEqual(call.calleeIsOwner, false);
});

test("OC-P1-62: Schalter AUS, Tenant gepinnt, Ziel = eigene Nummer -> calleeIsOwner false", async () => {
  const { call } = await callAndReadFlag({
    env: { OWNER_SELF_CALL_ENABLED: "false", OWNER_SELF_CALL_TENANT_IDS: BOOTSTRAP_TENANT_ID },
    to: OWN,
  });
  assert.strictEqual(call.calleeIsOwner, false);
});

test("OC-P1-63: Schalter an, Allowlist LEER, Ziel = eigene Nummer -> calleeIsOwner false", async () => {
  const { call } = await callAndReadFlag({
    env: { OWNER_SELF_CALL_ENABLED: "true", OWNER_SELF_CALL_TENANT_IDS: "" },
    to: OWN,
  });
  assert.strictEqual(call.calleeIsOwner, false);
});

test("OC-P1-64: Schalter an, Allowlist ohne diesen Tenant, Ziel = eigene Nummer -> calleeIsOwner false", async () => {
  const { call } = await callAndReadFlag({
    env: { OWNER_SELF_CALL_ENABLED: "true", OWNER_SELF_CALL_TENANT_IDS: OTHER_TENANT },
    to: OWN,
  });
  assert.strictEqual(call.calleeIsOwner, false);
});

test("OC-P1-65: GET /api/state traegt calleeIsOwner:true, die private Nummer NIRGENDS NEU (nur legitim als call.to)", async () => {
  const srv = await starteHermesAufPglite({
    env: {
      ...BASE_CALL_ENV,
      OWNER_SELF_CALL_ENABLED: "true",
      OWNER_SELF_CALL_TENANT_IDS: BOOTSTRAP_TENANT_ID,
    },
    seed,
  });
  try {
    const placed = await postCall(srv.localUrl, { to: OWN });
    assert.equal(placed.status, HTTP_OK);
    const { callId } = await placed.json();

    const stateRes = await abrufMitFrist(`${srv.localUrl}/api/state`);
    assert.equal(stateRes.status, HTTP_OK);
    const stateJson = await stateRes.json();

    const call = stateJson.calls.find((entry) => entry.id === callId);
    assert.strictEqual(call.calleeIsOwner, true, "das Boolean erscheint - gewollt (publicCall-Denylist)");
    assert.equal(call.to, OWN, "call.to traegt die Nummer LEGITIM (das gewaehlte Ziel)");

    const sanitizedCalls = stateJson.calls.map((stateCall) => ohne(stateCall, "to", "from"));
    const sanitized = JSON.stringify({ ...stateJson, calls: sanitizedCalls });
    assert.ok(!sanitized.includes(OWN), "ausserhalb von call.to/call.from erscheint die Nummer nirgends neu");
    assert.ok(
      !JSON.stringify(stateJson.agent).includes(OWN),
      "agent.number ist die aktive DID, NICHT die private Nummer",
    );
  } finally {
    await srv.stop();
  }
});

async function anrufAnEigeneNummer({ env }) {
  const srv = await starteHermesAufPglite({
    env: { ...BASE_CALL_ENV, DIAGNOSTIC_RETENTION_DAYS: "7", ...env },
    seed,
  });
  try {
    const res = await postCall(srv.localUrl, { to: OWN, diagnostic: true });
    assert.equal(res.status, HTTP_OK);
    const json = await res.json();
    const call = (await srv.leseSpeicher()).calls.find((entry) => entry.id === json.callId);
    return { json, call };
  } finally {
    await srv.stop();
  }
}

test("OC-P1-67 (#8555 K6.1): OWNER_SELF_CALL_ENABLED=false, Ziel eigene Nummer mit diagnostic=true -> Anruf startet, weder Antwort noch Anruf tragen diagnostic", async () => {
  const { json, call } = await anrufAnEigeneNummer({ env: { OWNER_SELF_CALL_ENABLED: "false", OWNER_SELF_CALL_TENANT_IDS: "" } });
  assert.equal("diagnostic" in json, false, "die Antwort nennt kein diagnostic");
  assert.equal("diagnostic" in call, false, "der Anruf traegt kein diagnostic");
});

test("OC-P1-68 (#8555 K6.1): OWNER_SELF_CALL_ENABLED=true + Tenant gepinnt, Ziel eigene Nummer -> calleeIsOwner true, kein diagnostic", async () => {
  const { json, call } = await anrufAnEigeneNummer({ env: { OWNER_SELF_CALL_ENABLED: "true", OWNER_SELF_CALL_TENANT_IDS: BOOTSTRAP_TENANT_ID } });
  assert.strictEqual(call.calleeIsOwner, true);
  assert.equal("diagnostic" in json, false, "die Antwort nennt kein diagnostic");
  assert.equal("diagnostic" in call, false, "der Anruf traegt kein diagnostic");
});

test("OC-P1-69: OWNER_SELF_CALL_ENABLED=true + Allowlist LEER, Ziel eigene Nummer -> calleeIsOwner false, kein diagnostic", async () => {
  const { json, call } = await anrufAnEigeneNummer({ env: { OWNER_SELF_CALL_ENABLED: "true", OWNER_SELF_CALL_TENANT_IDS: "" } });
  assert.strictEqual(call.calleeIsOwner, false, "die Offenlegungs-Ausnahme haengt SEHR WOHL an der Allowlist");
  assert.equal("diagnostic" in json, false, "die Antwort nennt kein diagnostic");
  assert.equal("diagnostic" in call, false, "der Anruf traegt kein diagnostic");
});
