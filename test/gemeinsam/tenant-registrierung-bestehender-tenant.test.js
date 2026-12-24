import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { once } from "node:events";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { makePgStoreMitSperre, oeffneFassadeAufPglite } from "../pg-helpers.js";

const { speicher: store, db } = await oeffneFassadeAufPglite();

async function zweiteInstanz() {
  const speicher = makePgStoreMitSperre({
    withClient: (fn) => fn({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }),
  });
  await speicher.init();
  return speicher;
}

async function nummerInDerKundenzeile(id) {
  const { rows } = await db.query(`SELECT private_number FROM tenant WHERE id = $1`, [id]);
  return rows[0]?.private_number ?? null;
}

async function anmeldungInDerKundenzeile(id) {
  const { rows } = await db.query(`SELECT idp_subject FROM tenant WHERE id = $1`, [id]);
  return rows.map((zeile) => zeile.idp_subject);
}

const NUMMER_A = "+4915112345678";
const NUMMER_B = "+4915187654321";

let app;
let server;
let base;

before(async () => {
  const { operatorAuthPassThrough } = await import("../operator-route-app.js");
  const { withConfigNamespaces } = await import("../config-namespaces-helper.js");
  const { makeOnboardRoutes } = await import("../../src/kundenkonto/routen/api-onboard.js");
  app = express();
  app.use(express.json());
  app.use(
    makeOnboardRoutes({
      operatorAuth: operatorAuthPassThrough(),
      store,
      provisioning: {
        queueProvisioning: async () => ({ ok: true, wert: { jobId: "job_test1" } }),
        runProvisioningDrainExclusive: async () => {},
      },
      audit: () => {},
      config: withConfigNamespaces({
        defaultTenantBudgetCents: 0,
        geoEnabled: false,
        forceNumberCountry: "",
        provisioningCountry: "DE",
        provisioningEnabled: false,
        maxNumbersPerTenant: 10,
        maxNumbers: 100,
      }),
    }),
  );
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((r) => server.close(r)));

const onboard = (body) =>
  abrufMitFrist(`${base}/api/onboard`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

function tenantVon(id) {
  return store.load().tenants.filter((t) => t.id === id);
}

test("Erneute Registrierung ergaenzt fehlende idpSubject am bestehenden Tenant", async () => {
  await onboard({ tenantId: "t_sub-ergaenzt" });
  assert.deepEqual(await anmeldungInDerKundenzeile("t_sub-ergaenzt"), [null]);
  await onboard({ idpSubject: "sub-ergaenzt" });
  assert.deepEqual(await anmeldungInDerKundenzeile("t_sub-ergaenzt"), ["sub-ergaenzt"]);
});

test("Erneute Registrierung ueberschreibt vorhandene idpSubject nicht", async () => {
  await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ('t_sub-neu', 'active', 'sub-alt')");
  assert.equal(await store.ensureTenant("t_sub-neu"), true);
  await onboard({ idpSubject: "sub-neu" });
  assert.deepEqual(await anmeldungInDerKundenzeile("t_sub-neu"), ["sub-alt"]);
});

test("Erneute Registrierung setzt fehlende Privatnummer am bestehenden Tenant", async () => {
  await onboard({ tenantId: "t_nr1", country: "DE" });
  assert.equal(await store.tenantPrivateNumber("t_nr1"), null);
  await onboard({ tenantId: "t_nr1", privateNumber: NUMMER_A, country: "DE" });
  assert.equal(tenantVon("t_nr1").length, 1);
  assert.equal(await store.tenantPrivateNumber("t_nr1"), NUMMER_A);
  assert.equal(await nummerInDerKundenzeile("t_nr1"), NUMMER_A, "dauerhaft in der Kundenzeile");
  assert.equal((await (await zweiteInstanz()).kunde("t_nr1")).privateNumber, NUMMER_A, "auch auf einer zweiten Instanz");
});

test("Erneute Registrierung ueberschreibt vorhandene Privatnummer nicht", async () => {
  await onboard({ tenantId: "t_nr2", privateNumber: NUMMER_A, country: "DE" });
  await onboard({ tenantId: "t_nr2", privateNumber: NUMMER_B, country: "DE" });
  assert.equal(await nummerInDerKundenzeile("t_nr2"), NUMMER_A);
  assert.equal((await (await zweiteInstanz()).kunde("t_nr2")).privateNumber, NUMMER_A, "auch auf einer zweiten Instanz");
});

test("Erneute Registrierung ohne Nummer laesst vorhandene Privatnummer stehen", async () => {
  await onboard({ tenantId: "t_nr3", privateNumber: NUMMER_A, country: "DE" });
  await onboard({ tenantId: "t_nr3" });
  assert.equal(await nummerInDerKundenzeile("t_nr3"), NUMMER_A);
});

test("Erneute Registrierung ohne Nummer legt keinen Privatnummer-Eintrag an", async () => {
  await onboard({ tenantId: "t_leer" });
  await onboard({ tenantId: "t_leer" });
  assert.equal(tenantVon("t_leer").length, 1);
  assert.equal(await nummerInDerKundenzeile("t_leer"), null);
});

test("Neuer Tenant ohne idpSubject traegt kein idpSubject-Feld", async () => {
  const res = await onboard({ tenantId: "t_neu" });
  assert.equal(res.status, 200);
  assert.equal("idpSubject" in tenantVon("t_neu")[0], false);
});

test("Neuer Tenant mit idpSubject speichert es", async () => {
  const res = await onboard({ idpSubject: "sub-1" });
  assert.equal(res.status, 200);
  assert.equal(tenantVon("t_sub-1")[0].idpSubject, "sub-1");
  assert.equal(store.tenantIdpSubject("t_sub-1"), "sub-1");
});

test("setPrivateNumber fuer unbekannten Tenant nennt die Tenant-ID im Fehler", async () => {
  await assert.rejects(async () => store.setPrivateNumber("t_unbekannt", NUMMER_A), /t_unbekannt/);
});
