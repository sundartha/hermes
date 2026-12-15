import { test } from "node:test";
import assert from "node:assert/strict";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";

const OWN = "+491713920012";
const FOREIGN = "+491729999001";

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

const postCall = (url, body) =>
  abrufMitFrist(`${url}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ objective: "Test", opening_sentence: "Es geht um Folgendes: Test.", ...body }),
  });

test("P2b-40: to=eigene Nummer + diagnostic=true -> gewaehrt (Response UND Store)", async () => {
  const srv = await starteHermesAufPglite({
    env: { ALLOWED_COUNTRY_CODES: "+49", ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]), DIAGNOSTIC_RETENTION_DAYS: "7" },
    seed,
  });
  try {
    const res = await postCall(srv.localUrl, { to: OWN, diagnostic: true });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.diagnostic, true);
    const call = (await srv.leseSpeicher()).calls.find((c) => c.id === json.callId);
    assert.equal(call.diagnostic, true);
  } finally {
    await srv.stop();
  }
});

test("P2b-41 (Scope-Beweis): to=fremde Nummer + diagnostic=true -> still verworfen", async () => {
  const srv = await starteHermesAufPglite({
    env: { ALLOWED_COUNTRY_CODES: "+49", ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]), DIAGNOSTIC_RETENTION_DAYS: "7" },
    seed,
  });
  try {
    const res = await postCall(srv.localUrl, { to: FOREIGN, diagnostic: true });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.diagnostic, false);
    const call = (await srv.leseSpeicher()).calls.find((c) => c.id === json.callId);
    assert.equal(call.diagnostic, false);
  } finally {
    await srv.stop();
  }
});

test("P2b-42: to=eigene Nummer OHNE diagnostic-Feld -> gewaehrt (GQ-P11)", async () => {
  const srv = await starteHermesAufPglite({
    env: { ALLOWED_COUNTRY_CODES: "+49", ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]), DIAGNOSTIC_RETENTION_DAYS: "7" },
    seed,
  });
  try {
    const res = await postCall(srv.localUrl, { to: OWN });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.diagnostic, true);
    const call = (await srv.leseSpeicher()).calls.find((c) => c.id === json.callId);
    assert.equal(call.diagnostic, true);
  } finally {
    await srv.stop();
  }
});

test("GQ-P11-8: to=eigene Nummer + diagnostic=false -> still verworfen (Opt-out wirkt bis in den Store)", async () => {
  const srv = await starteHermesAufPglite({
    env: { ALLOWED_COUNTRY_CODES: "+49", ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]), DIAGNOSTIC_RETENTION_DAYS: "7" },
    seed,
  });
  try {
    const res = await postCall(srv.localUrl, { to: OWN, diagnostic: false });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.diagnostic, false);
    const call = (await srv.leseSpeicher()).calls.find((c) => c.id === json.callId);
    assert.equal(call.diagnostic, false);
  } finally {
    await srv.stop();
  }
});

test("P2b-43: DIAGNOSTIC_RETENTION_DAYS=0 -> Feature-Aus wirkt am Producer (kein Grant trotz Scope-Treffer)", async () => {
  const srv = await starteHermesAufPglite({
    env: { ALLOWED_COUNTRY_CODES: "+49", ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]), DIAGNOSTIC_RETENTION_DAYS: "0" },
    seed,
  });
  try {
    const res = await postCall(srv.localUrl, { to: OWN, diagnostic: true });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.diagnostic, false);
  } finally {
    await srv.stop();
  }
});
