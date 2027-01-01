import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { provisionAuditDetail, provisionCleared } from "../../src/billing/provision-outcome.ts";
import { makeOnboardRoutes } from "../../src/kundenkonto/eingang.ts";
import { mitRoutenServer, postJson } from "../anrufe/routen-server.js";
import { operatorAuthPassThrough } from "../operator-route-app.js";
import { makePgTestStore } from "../pg-helpers.js";
import { abgleichMitAbos, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";
import { mandantZuAnmeldungIn } from "../helpers/mandant-zu-anmeldung.js";

const neuerSpeicher = async () => (await makePgTestStore()).store;

async function speicherMitAktivemMandanten(tenantId) {
  const { store, db } = await makePgTestStore();
  await db.query("INSERT INTO tenant (id, status, kyc_level) VALUES ($1, 'active', 'card')", [tenantId]);
  assert.equal(await store.ensureTenant(tenantId), true);
  return store;
}

const HTTP_OK = 200;
const HTTP_CONFLICT = 409;
const AUFTRAG = Object.freeze({ reason: "redrive", numberId: "num_ausloeser", jobId: "job_ausloeser" });

async function wiederholung(tenantId, ergebnis) {
  const speicher = await speicherMitAktivemMandanten(tenantId);
  const protokoll = [];
  const router = makeOnboardRoutes({
    store: speicher,
    mandantZuAnmeldung: mandantZuAnmeldungIn(speicher),
    config,
    audit: (aktion, _anfrage, detail) => protokoll.push([aktion, detail]),
    provisioning: { triggerTenantProvisioning: async () => ergebnis },
    operatorAuth: operatorAuthPassThrough(),
  });
  return mitRoutenServer(router, async (basis) => {
    const antwort = await postJson(`${basis}/api/onboard/retry`, { tenantId });
    return { status: antwort.status, text: await antwort.text(), protokoll };
  });
}

test("Der Ausgang des Nummern-Ausloesers entscheidet ueber Klaerung und Pruefprotokoll-Zeile", () => {
  const faelle = [
    [{ ok: true, wert: { reason: "queued" } }, true, "provision=queued"],
    [{ ok: true, wert: { reason: "redrive" } }, true, "provision=redrive"],
    [{ ok: true, wert: { reason: "dry_run" } }, true, "provision=dry_run"],
    [{ ok: true, wert: { reason: "already_provisioned" } }, true, "provision=already_provisioned"],
    [{ ok: false, fehler: "already_provisioned" }, true, "provision=already_provisioned"],
    [{ ok: false, fehler: "tenant_cap" }, false, "provision=withheld:tenant_cap"],
    [{ ok: false, fehler: "persist_error" }, false, "provision=withheld:persist_error"],
    [{ ok: false, fehler: "tenant_inactive" }, false, "provision=withheld:tenant_inactive"],
    [{ ok: true, wert: { reason: "ein_frei_erfundener_grund" } }, false, "provision=withheld:ein_frei_erfundener_grund"],
    [{ ok: false, fehler: { reason: "tenant_cap" } }, false, "provision=withheld:tenant_cap"],
    [{ ok: true, wert: {} }, false, "provision=none"],
    [{}, false, "provision=none"],
    [null, false, "provision=none"],
    [undefined, false, "provision=none"],
  ];
  for (const [ergebnis, geklaert, zeile] of faelle) {
    assert.equal(provisionCleared(ergebnis), geklaert, JSON.stringify(ergebnis));
    assert.equal(provisionAuditDetail(ergebnis), zeile, JSON.stringify(ergebnis));
  }
});

test("Ein bezahltes Abo mit zurueckgehaltener Nummer bleibt unaktiviert und nennt den Grund im Pruefprotokoll", async () => {
  const speicher = await neuerSpeicher();
  const tenant = "t_ausloeser_abo";
  await speicher.bootstrapTenant("+493055500901", tenant, "telnyx");
  const protokoll = [];
  const ergebnis = await abgleichMitAbos({
    tenant,
    store: speicher,
    abos: [stripeAbo({ id: "sub_ausloeser" })],
    audit: (aktion, _anfrage, detail) => protokoll.push([aktion, detail]),
    provision: async () => ({ ok: false, fehler: "tenant_cap" }),
  });
  await speicher.schreibvorgaengeAbwarten();
  assert.equal(ergebnis.aktivierung.activated, false);
  assert.equal(provisionAuditDetail(ergebnis.aktivierung.provisioned), "provision=withheld:tenant_cap");
  const [, zeile] = protokoll.find(([aktion]) => aktion === "stripe_webhook_activate");
  assert.match(zeile, / provision=withheld:tenant_cap$/);
});

test("Eine gelungene Wiederholung antwortet mit Nummer, Grund und Auftrag wie bisher", async () => {
  const tenant = "t_ausloeser_gelungen";
  const antwort = await wiederholung(tenant, { ok: true, wert: AUFTRAG });
  assert.equal(antwort.status, HTTP_OK);
  assert.equal(
    antwort.text,
    `{"tenantId":"${tenant}","numberId":"num_ausloeser","reason":"redrive","jobId":"job_ausloeser"}`,
  );
  assert.deepEqual(antwort.protokoll, [["onboard_retry", `tenant=${tenant} ok=true grund=redrive`]]);
});

test("Eine abgelehnte Wiederholung antwortet mit Status wie bisher und dem Grund als Kennung", async () => {
  const tenant = "t_ausloeser_abgelehnt";
  const antwort = await wiederholung(tenant, { ok: false, fehler: "tenant_cap" });
  assert.equal(antwort.status, HTTP_CONFLICT);
  assert.equal(antwort.text, '{"error":"tenant_cap"}', "error ist der Grund der Ablehnung");
  assert.deepEqual(antwort.protokoll, [["onboard_retry", `tenant=${tenant} ok=false grund=tenant_cap`]]);
});
