import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import express from "express";
import { makeOnboardRoutes } from "../../src/kundenkonto/routen/api-onboard.js";
import { operatorAuthPassThrough } from "../operator-route-app.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { speicherMitNummern, warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;

const postJson = (app, path, body) =>
  abrufMitFrist(`${app.base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

function onboardConfig(overrides = {}) {
  return withConfigNamespaces({
    maxNumbersPerTenant: 1,
    provisioningEnabled: false,
    provisioningCountry: "DE",
    forceNumberCountry: "",
    geoEnabled: false,
    defaultTenantBudgetCents: 0,
    ...overrides,
  });
}

function fakeProvisioning() {
  const calls = { queueProvisioning: [], drainRuns: 0 };
  const ereignisse = new EventEmitter();
  return {
    calls,
    ereignisse,
    queueProvisioning: async (numberId, tenantId) => {
      calls.queueProvisioning.push({ numberId, tenantId });
      return { ok: true, wert: { jobId: "job_test1" } };
    },
    runProvisioningDrainExclusive: async () => {
      calls.drainRuns++;
      ereignisse.emit("aenderung", "drain");
    },
  };
}

async function startOnboardApp({ config = onboardConfig(), provisioning = fakeProvisioning(), audit = () => {} } = {}) {
  const { store, db } = await speicherMitNummern({});
  const app = express();
  app.use(express.json());
  app.use(
    makeOnboardRoutes({
      store,
      config,
      audit,
      provisioning,
      operatorAuth: operatorAuthPassThrough(),
    }),
  );
  const server = await new Promise((r) => {
    const s = app.listen(0, "127.0.0.1", () => r(s));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    kundenZurAnmeldung: async (idpSubject) => (await db.query("SELECT id FROM tenant WHERE idp_subject = $1", [idpSubject])).rows.map(({ id }) => id),
    nummern: async (tenantId) => (await store.nummernbildVon(tenantId)).numbers,
    kunde: (tenantId) => store.kunde(tenantId),
    provisioning,
    close: () => new Promise((r) => server.close(r)),
  };
}

const waitForDrainRun = (t, app) =>
  warteBis(t, { quellen: [app.provisioning.ereignisse] }, () => app.provisioning.calls.drainRuns >= 1);

test("Dry-Run (Default): onboard registriert + fragt an, Nummer bleibt 'provisioning', KEIN Geld", async () => {
  const app = await startOnboardApp();
  try {
    const res = await postJson(app, "/api/onboard", { tenantId: "t_user1" });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.status, "provisioning");
    assert.equal(json.provisioning, "disabled");
    assert.ok(await app.kunde("t_user1"), "Tenant registriert");
    const num = (await app.nummern("t_user1")).find((n) => n.id === json.numberId);
    assert.equal(num.status, "provisioning");
    assert.equal(num.e164, null, "Nummer in Einrichtung hat keine e164 (kein Kauf)");
    assert.equal(num.tenantId, "t_user1");
    assert.deepEqual(app.provisioning.calls.queueProvisioning, [], "Dry-Run ruft das Provisioning-Double nie");
  } finally {
    await app.close();
  }
});

const TENANT_ID_REQUIRED_MESSAGE = "invalid_tenant_id";

test("Fehlende tenantId -> 400 mit dem geteilten requireValidTenantId-Text (POST /api/onboard)", async () => {
  const app = await startOnboardApp();
  try {
    const res = await postJson(app, "/api/onboard", {});
    assert.equal(res.status, 400);
    const json = await res.json();
    assert.equal(json.error, TENANT_ID_REQUIRED_MESSAGE);
  } finally {
    await app.close();
  }
});

test("Fehlende tenantId -> 400 mit demselben Text wie /api/onboard (POST /api/onboard/retry)", async () => {
  const app = await startOnboardApp();
  try {
    const res = await postJson(app, "/api/onboard/retry", {});
    assert.equal(res.status, 400);
    const json = await res.json();
    assert.equal(json.error, TENANT_ID_REQUIRED_MESSAGE);
  } finally {
    await app.close();
  }
});

test("Per-Tenant-Cap blockt die zweite Nummer desselben Tenants -> 409 tenant_cap, es bleibt bei einer Nummer, und das Pruefprotokoll nennt die Ablehnung", async () => {
  const pruefprotokoll = [];
  const audit = (aktion, _anfrage, detail) => pruefprotokoll.push([aktion, detail]);
  const app = await startOnboardApp({ config: onboardConfig({ maxNumbersPerTenant: 1 }), audit });
  try {
    assert.equal((await postJson(app, "/api/onboard", { tenantId: "t_user1" })).status, 200);
    const second = await postJson(app, "/api/onboard", { tenantId: "t_user1" });
    assert.equal(second.status, 409);
    assert.deepEqual(await second.json(), { error: "tenant_cap" });
    assert.equal((await app.nummern("t_user1")).length, 1);
    assert.deepEqual(pruefprotokoll.filter(([aktion]) => aktion === "onboard_denied"), [["onboard_denied", "tenant=t_user1 grund=tenant_cap"]]);
  } finally {
    await app.close();
  }
});

for (const [eingabe, privateNumber] of [
  ["eine gültige Nummer", "+4915112345678"],
  ["keine Nummer, sondern Text", "not-a-number"],
]) {
  test(`Enthält die Anmeldung eines neuen Kunden als eigene Nummer ${eingabe}, wird er angelegt, und seine eigene Nummer bleibt leer`, async () => {
    const app = await startOnboardApp();
    try {
      const res = await postJson(app, "/api/onboard", { tenantId: "t_eigene_nummer", firstName: "Ada", privateNumber });
      const antwort = await res.json();
      assert.equal(res.status, 200, JSON.stringify(antwort));
      assert.equal(antwort.status, "provisioning");
      const { ownerName, privateNumber: gespeichert } = await app.kunde("t_eigene_nummer");
      assert.deepEqual({ ownerName, gespeichert }, { ownerName: "Ada", gespeichert: null });
    } finally {
      await app.close();
    }
  });
}

test("PROVISIONING_ENABLED: Route antwortet SOFORT 'queued', queueProvisioning bekommt numberId+tenantId, Drain angestossen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const app = await startOnboardApp({ config: onboardConfig({ provisioningEnabled: true }) });
  try {
    const res = await postJson(app, "/api/onboard", { tenantId: "t_user1" });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.status, "provisioning");
    assert.equal(json.provisioning, "queued");
    assert.equal(json.jobId, "job_test1");

    assert.deepEqual(app.provisioning.calls.queueProvisioning, [
      { numberId: json.numberId, tenantId: "t_user1" },
    ]);
    await waitForDrainRun(t, app);
  } finally {
    await app.close();
  }
});

const UNGUELTIGE_TENANT_KOERPER = [
  ["leeres Array", []],
  ["Array mit Objekt", [{ tenantId: "t_arr" }]],
  ["tenantId Zahl", { tenantId: 5 }],
  ["tenantId leer", { tenantId: "" }],
  ["tenantId null", { tenantId: null }],
  ["tenantId Array", { tenantId: ["t_arr"] }],
  ["tenantId Objekt", { tenantId: {} }],
];

test("Körper ohne gültige tenantId antwortet 400 mit dem geteilten Text (onboard und retry)", async () => {
  const app = await startOnboardApp();
  try {
    for (const pfad of ["/api/onboard", "/api/onboard/retry"]) {
      for (const [fall, koerper] of UNGUELTIGE_TENANT_KOERPER) {
        const res = await postJson(app, pfad, koerper);
        assert.equal(res.status, 400, `${pfad} ${fall}`);
        assert.deepEqual(await res.json(), { error: TENANT_ID_REQUIRED_MESSAGE }, `${pfad} ${fall}`);
      }
    }
  } finally {
    await app.close();
  }
});

test("idpSubject als null, Zahl oder Array wird mit 400 abgelehnt, ein gültiger Wert bestimmt den Tenant", async () => {
  const app = await startOnboardApp();
  try {
    for (const idpSubject of [null, 5, ["a"], ""]) {
      const res = await postJson(app, "/api/onboard", { tenantId: "t_sub", idpSubject });
      assert.equal(res.status, 400, JSON.stringify(idpSubject));
      assert.equal((await res.json()).error, "invalid_idp_subject", "Kennung statt Satz");
    }
    const ok = await postJson(app, "/api/onboard", { idpSubject: "sub-onboard-1" });
    assert.equal(ok.status, 200);
    assert.deepEqual(await app.kundenZurAnmeldung("sub-onboard-1"), ["t_sub-onboard-1"]);
  } finally {
    await app.close();
  }
});

test("country und Namen aus dem Körper wirken; country als Zahl fällt auf das Standardland", async () => {
  const app = await startOnboardApp();
  try {
    const at = await (await postJson(app, "/api/onboard", { tenantId: "t_at", country: "AT", firstName: "Eva", lastName: "Muster" })).json();
    assert.equal(at.country, "AT");
    const { ownerName } = await app.kunde("t_at");
    assert.ok(ownerName.includes("Eva"));
    assert.ok(ownerName.includes("Muster"));
    const zahl = await (await postJson(app, "/api/onboard", { tenantId: "t_zahl", country: 49 })).json();
    assert.equal(zahl.country, "DE");
  } finally {
    await app.close();
  }
});
