import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { once } from "node:events";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { eigeneNummerVerbinden } from "../helpers/eigene-nummer-verbinden.js";
import { makePgStoreMitSperre, oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";

const { speicher: store, db } = await oeffneFassadeAufTestdatenbank();

async function zweiteInstanz() {
  const speicher = makePgStoreMitSperre({
    withClient: (fn) => fn({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }),
  });
  await speicher.init();
  return speicher;
}

async function kundenzeile(id) {
  const { rows } = await db.query(`SELECT status, owner_name, first_name, idp_subject, private_number FROM tenant WHERE id = $1`, [id]);
  assert.equal(rows.length, 1, `genau eine Kundenzeile zu ${id}`);
  return rows[0];
}

const nummerInDerKundenzeile = async (id) => (await kundenzeile(id)).private_number;
const anmeldungInDerKundenzeile = async (id) => (await kundenzeile(id)).idp_subject;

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

test("Erneute Registrierung ergaenzt fehlende idpSubject am bestehenden Tenant", async () => {
  await onboard({ tenantId: "t_sub-ergaenzt" });
  assert.equal(await anmeldungInDerKundenzeile("t_sub-ergaenzt"), null);
  await onboard({ idpSubject: "sub-ergaenzt" });
  assert.equal(await anmeldungInDerKundenzeile("t_sub-ergaenzt"), "sub-ergaenzt");
});

test("Erneute Registrierung ueberschreibt vorhandene idpSubject nicht", async () => {
  await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ('t_sub-neu', 'active', 'sub-alt')");
  await onboard({ idpSubject: "sub-neu" });
  assert.equal(await anmeldungInDerKundenzeile("t_sub-neu"), "sub-alt");
});

test("Eine erneute Registrierung mit einer eingetippten Nummer speichert sie nicht", async () => {
  await onboard({ tenantId: "t_nr1", country: "DE" });
  const erneut = await onboard({ tenantId: "t_nr1", privateNumber: NUMMER_A, country: "DE" });
  assert.equal(erneut.status, 200);
  assert.equal(await nummerInDerKundenzeile("t_nr1"), null);
});

test("Eine erneute Registrierung mit einer anderen Nummer laesst die per Anruf bestaetigte Nummer stehen", async () => {
  await onboard({ tenantId: "t_nr2", country: "DE" });
  await eigeneNummerVerbinden(store, "t_nr2", NUMMER_A);
  const erneut = await onboard({ tenantId: "t_nr2", privateNumber: NUMMER_B, country: "DE" });
  assert.equal(erneut.status, 200);
  assert.equal(await nummerInDerKundenzeile("t_nr2"), NUMMER_A);
  assert.equal((await (await zweiteInstanz()).kunde("t_nr2")).privateNumber, NUMMER_A, "auch auf einer zweiten Instanz");
});

test("Eine erneute Registrierung ohne Nummer laesst die per Anruf bestaetigte Nummer stehen", async () => {
  await onboard({ tenantId: "t_nr3", country: "DE" });
  await eigeneNummerVerbinden(store, "t_nr3", NUMMER_A);
  const erneut = await onboard({ tenantId: "t_nr3" });
  assert.equal(erneut.status, 200);
  assert.equal(await nummerInDerKundenzeile("t_nr3"), NUMMER_A);
});

test("Erneute Registrierung ohne Nummer legt keinen Privatnummer-Eintrag an", async () => {
  await onboard({ tenantId: "t_leer" });
  await onboard({ tenantId: "t_leer" });
  assert.equal(await nummerInDerKundenzeile("t_leer"), null);
});

test("Neuer Tenant ohne idpSubject steht ohne Anmeldung in der Datenbank", async () => {
  const res = await onboard({ tenantId: "t_neu" });
  assert.equal(res.status, 200);
  assert.equal(await anmeldungInDerKundenzeile("t_neu"), null);
});

test("Neuer Tenant mit idpSubject speichert es", async () => {
  const res = await onboard({ idpSubject: "sub-1" });
  assert.equal(res.status, 200);
  assert.equal(await anmeldungInDerKundenzeile("t_sub-1"), "sub-1");
});

test("Ein neuer Kunde ist nach der Anmeldung aktiv, traegt Name und Anmeldung, und eine zweite Instanz findet ihn darueber", async () => {
  const res = await onboard({ idpSubject: "sub-ada", firstName: "Ada" });
  assert.equal(res.status, 200);
  const zeile = await kundenzeile("t_sub-ada");
  assert.equal(zeile.status, "active");
  assert.equal(zeile.owner_name, "Ada");
  assert.equal(zeile.idp_subject, "sub-ada");
  assert.equal(await (await zweiteInstanz()).mandantZuAnmeldung("sub-ada"), "t_sub-ada");
});

test("Ein mehrteiliger Nachname bleibt bei der Anmeldung vollstaendig, die Anrede nimmt nur den Vornamen", async () => {
  await onboard({ tenantId: "t_mehrteilig", firstName: "Antonio", lastName: "Fotiadis dos Santos Francisco" });
  const { ownerName, firstName } = await store.tenantContext("t_mehrteilig");
  assert.equal(ownerName, "Antonio Fotiadis dos Santos Francisco");
  assert.equal(firstName, "Antonio");
});

test("Ein neuer Kunde, der bei Vor- und Nachname nur Leerzeichen angibt, wird ohne Namen gespeichert", async () => {
  const res = await onboard({ tenantId: "t_leerzeichen", firstName: "   ", lastName: "  " });
  assert.equal(res.status, 200);
  const { owner_name, first_name } = await kundenzeile("t_leerzeichen");
  assert.deepEqual({ owner_name, first_name }, { owner_name: null, first_name: null });
});

test("Erneute Registrierung ueberschreibt einen vorhandenen Namen nicht", async () => {
  await onboard({ tenantId: "t_name", firstName: "Alt" });
  const erneut = await onboard({ tenantId: "t_name", firstName: "Neu" });
  assert.equal(erneut.status, 200);
  assert.equal((await kundenzeile("t_name")).owner_name, "Alt");
});

test("Ein gesperrter Kunde bleibt nach erneuter Anmeldung gesperrt und bekommt 403 tenant_inactive", async () => {
  await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ('t_sub-gesperrt', 'suspended', 'sub-gesperrt')");
  const res = await onboard({ idpSubject: "sub-gesperrt", firstName: "Maria", lastName: "M" });
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: "tenant_inactive" });
  const zeile = await kundenzeile("t_sub-gesperrt");
  assert.equal(zeile.status, "suspended");
  assert.equal(zeile.idp_subject, "sub-gesperrt");
});
