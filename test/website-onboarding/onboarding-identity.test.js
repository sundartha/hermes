import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { seedState, TELNYX_TEST_SIGNATURE_HEADERS } from "../helpers.js";
import { makePgTestStore, starteHermesAufPglite } from "../pg-helpers.js";
import { nummerAendern } from "../helpers/nummern-in-datenbank.js";
import { makeOnboardRoutes } from "../../src/kundenkonto/routen/api-onboard.js";
import { operatorAuthPassThrough } from "../operator-route-app.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { tenantIdForSubject } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";

const OWNER_NAME = "Maria";

function onboardConfig(overrides = {}) {
  return withConfigNamespaces({
    maxNumbers: 5,
    maxNumbersPerTenant: 1,
    provisioningEnabled: false,
    provisioningCountry: "DE",
    forceNumberCountry: "",
    geoEnabled: false,
    defaultTenantBudgetCents: 0,
    ...overrides,
  });
}

function zustandsSpeicher(state) {
  return {
    load: () => state,
    save: () => {},
    withStoreLock: (fn) => Promise.resolve().then(fn),
    mandantZuAnmeldung: async (sub) => state.tenants.find((t) => t.idpSubject === sub)?.id ?? null,
  };
}

async function onboardSpeicher(state) {
  if (state) return { store: zustandsSpeicher(state), db: null };
  return makePgTestStore();
}

async function startOnboardApp({ state, config = onboardConfig(), provisioning } = {}) {
  const { store, db } = await onboardSpeicher(state);
  const app = express();
  app.use(express.json());
  app.use(
    makeOnboardRoutes({
      store,
      config,
      audit: () => {},
      provisioning: provisioning ?? {
        queueProvisioning: async () => ({ ok: true, jobId: "job_test1" }),
        runProvisioningDrainExclusive: async () => {},
      },
      operatorAuth: operatorAuthPassThrough(),
    }),
  );
  const server = await new Promise((r) => {
    const s = app.listen(0, "127.0.0.1", () => r(s));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    state: store.load(),
    db,
    nummern: async (tenantId) => (await store.nummernbildVon(tenantId)).numbers,
    kunde: (tenantId) => store.kunde(tenantId),
    close: () => new Promise((r) => server.close(r)),
  };
}

async function postElRueckfallDesLetztenAnrufs(srv) {
  const { calls } = await srv.leseSpeicher();
  const callId = calls.at(-1).id;
  return abrufMitFrist(`${srv.localUrl}/voice/el-rueckfall?callId=${callId}&quelle=dial_ende`, {
    method: "POST",
    headers: TELNYX_TEST_SIGNATURE_HEADERS,
    body: new URLSearchParams({ CallSid: `rueckfall-${callId}` }),
  });
}

const postJson = (app, path, body) =>
  abrufMitFrist(`${app.base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

test("onboard mit firstName -> Tenant-Record traegt ownerName", async () => {
  const app = await startOnboardApp();
  try {
    const res = await postJson(app, "/api/onboard", { tenantId: "t_maria", firstName: OWNER_NAME });
    assert.equal(res.status, 200);
    const kunde = await app.kunde("t_maria");
    assert.equal(kunde.ownerName, OWNER_NAME);
    assert.equal(kunde.firstName, OWNER_NAME);
  } finally {
    await app.close();
  }
});

test("onboard ohne Namen -> Kunde ohne ownerName (Owner-Fallback)", async () => {
  const app = await startOnboardApp();
  try {
    const res = await postJson(app, "/api/onboard", { tenantId: "t_plain" });
    assert.equal(res.status, 200);
    const { rows } = await app.db.query("SELECT owner_name FROM tenant WHERE id = 't_plain'");
    assert.deepEqual(rows.map((zeile) => zeile.owner_name), [null], "kein leerer oder gesetzter Name am Kunden");
  } finally {
    await app.close();
  }
});

test("onboard mit idpSubject -> genau ein idp-gebundener Tenant t_<sub>", async () => {
  const app = await startOnboardApp();
  try {
    const res = await postJson(app, "/api/onboard", { idpSubject: "sub-maria", firstName: OWNER_NAME });
    assert.equal(res.status, 200);
    const { rows } = await app.db.query("SELECT id FROM tenant WHERE idp_subject = 'sub-maria'");
    assert.deepEqual(rows.map((zeile) => zeile.id), ["t_sub-maria"]);
    assert.equal((await app.kunde("t_sub-maria")).ownerName, OWNER_NAME);
  } finally {
    await app.close();
  }
});

test("AUTH-P4-7: ungueltige tenantId/idpSubject -> 400 mit Kennung, erlaubt sind hoechstens 254 Zeichen", async () => {
  const LAENGSTE_ERLAUBTE_KENNUNG = "a".repeat(254);
  const ZU_LANGE_KENNUNG = `${LAENGSTE_ERLAUBTE_KENNUNG}a`;
  const app = await startOnboardApp();
  try {
    for (const tenantId of ["a b", ZU_LANGE_KENNUNG]) {
      const badTenant = await postJson(app, "/api/onboard", { tenantId });
      assert.equal(badTenant.status, 400);
      assert.deepEqual(await badTenant.json(), { error: "invalid_tenant_id" });
    }

    for (const idpSubject of ["a b", ZU_LANGE_KENNUNG]) {
      const badSub = await postJson(app, "/api/onboard", { idpSubject, tenantId: "t_ok" });
      assert.equal(badSub.status, 400);
      assert.deepEqual(await badSub.json(), { error: "invalid_idp_subject" });
    }

    const laengsteErlaubte = await postJson(app, "/api/onboard", { tenantId: LAENGSTE_ERLAUBTE_KENNUNG });
    assert.equal(laengsteErlaubte.status, 200, "254 Zeichen sind noch erlaubt");
  } finally {
    await app.close();
  }
});

test("onboard mit Whitespace-idpSubject -> 400", async () => {
  const app = await startOnboardApp();
  try {
    const res = await postJson(app, "/api/onboard", { idpSubject: "  " });
    assert.equal(res.status, 400);
  } finally {
    await app.close();
  }
});

const MERGED_SUB = "sub-merged-owner";
const CANONICAL_TENANT_ID = "t_canonical_owner";

test("onboard mit gemergtem idpSubject -> 409, kein Zweit-Tenant, keine Zweit-Nummer", async () => {
  const seed = seedState({
    tenants: [{ id: CANONICAL_TENANT_ID, status: "active", idpSubject: MERGED_SUB }],
    numbers: [],
  });
  const app = await startOnboardApp({ state: seed });
  try {
    const before = app.state.tenants.length;
    const res = await postJson(app, "/api/onboard", { idpSubject: MERGED_SUB, firstName: "Zweit" });
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.equal(body.error, "sub_already_merged", "Kennung statt Satz");
    assert.equal(app.state.tenants.length, before, "kein Zweit-Tenant angelegt");
    assert.ok(
      !app.state.tenants.some((t) => t.id === tenantIdForSubject(MERGED_SUB)),
      "t_sub-merged-owner (Zweit-Tenant) wurde NICHT erzeugt",
    );
    assert.equal(
      app.state.numbers.filter((n) => n.tenantId === tenantIdForSubject(MERGED_SUB)).length,
      0,
      "kein Nummer-Request fuer den verhinderten Zweit-Tenant (kein Telnyx-DID-Kauf)",
    );
  } finally {
    await app.close();
  }
});

test("Identitaets-Kreis: onboard firstName + aktive Nummer -> Inbound nennt Maria", async () => {
  const ACTIVE_E164 = "+4915799990001";
  const onboardApp = await startOnboardApp({
    config: onboardConfig({ provisioningEnabled: true, maxNumbers: 10 }),
    provisioning: {
      queueProvisioning: async (numberId) => {
        await nummerAendern(onboardApp.db, { id: numberId, tenantId: "t_maria", e164: ACTIVE_E164, status: "active" });
        return { ok: true, wert: { jobId: "job_identity1" } };
      },
      runProvisioningDrainExclusive: async () => {},
    },
  });
  try {
    const onb = await postJson(onboardApp, "/api/onboard", { tenantId: "t_maria", firstName: OWNER_NAME });
    const j = await onb.json();
    assert.equal(j.provisioning, "queued");
    const num = (await onboardApp.nummern("t_maria")).find((n) => n.id === j.numberId);
    assert.equal(num.status, "active");
    assert.equal(num.e164, ACTIVE_E164);
  } finally {
    await onboardApp.close();
  }

  const numbers = await onboardApp.nummern("t_maria");
  const { ownerName, firstName, country } = await onboardApp.kunde("t_maria");
  const { rows } = await onboardApp.db.query("SELECT id, status FROM tenant WHERE id = 't_maria'");
  const mitKontingent = rows.map(({ id, status }) => ({ id, status, ownerName, firstName, country, ...kontingentSaat() }));
  const srv = await starteHermesAufPglite({
    seed: seedState({ tenants: mitKontingent, numbers }),
    vorStart: [{ text: "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = $1", werte: ["t_maria"] }],
  });
  try {
    const inbound = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
      method: "POST",
      body: new URLSearchParams({ CallSid: "CAm", From: "+4915112345678", To: ACTIVE_E164 }),
    });
    assert.equal(inbound.status, 200);
    assert.match(await inbound.text(), /<Dial/);
    assert.match(await (await postElRueckfallDesLetztenAnrufs(srv)).text(), /Maria/);
  } finally {
    await srv.stop();
  }
});
