import assert from "node:assert/strict";
import { test } from "node:test";

import express from "express";

import { config as basisKonfiguration } from "../../src/config.ts";
import { createQueue, makeProvisioningOrchestrator } from "../../src/nummern/eingang.ts";
import { makeOnboardRoutes } from "../../src/kundenkonto/eingang.ts";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { makeConfigOverrides } from "../helpers.js";
import { operatorAuthPassThrough, startRouterApp } from "../operator-route-app.js";
import { auftraegeIn, legeNummernAn, makePgTestStore, nummernIn } from "../pg-helpers.js";
import { mandantZuAnmeldungIn } from "../helpers/mandant-zu-anmeldung.js";

const { withConfigOverrides } = makeConfigOverrides(basisKonfiguration);
const MANDANT = "t_nummernauftrag";
const NUMMER = "num_auftrag";
const NEUE_NUMMER = { id: NUMMER, tenantId: MANDANT, provider: "telnyx", status: "provisioning", country: "US" };

async function aufbau(t, { auftragsspurScheitert = false } = {}) {
  t.mock.method(console, "error", () => {});
  const { store, db } = await makePgTestStore();
  const queue = withConfigOverrides({ queueBackend: "memory" }, () => createQueue());
  if (auftragsspurScheitert)
    t.mock.method(queue, "enqueue", async () => {
      throw new Error("Warteschlange nicht erreichbar");
    });
  const config = withConfigNamespaces({
    ...OHNE_EL_ZUGANG,
    paymentEnabled: false,
    provisioningEnabled: true,
    provisioningCountry: "DE",
    forceNumberCountry: "",
    geoEnabled: false,
    defaultTenantBudgetCents: 0,
    maxNumbersPerTenant: 1,
  });
  const orchestrator = makeProvisioningOrchestrator({
    store,
    config,
    queue,
    billing: {},
    metering: {},
    numberProvisioning: () => ({}),
    handleProvisionJob: async () => ({}),
    audit: () => {},
    classifyQueuedProvisioningJobs: () => ({ close: [], hold: [], redrive: [] }),
    findNumber: (zustand, id) => zustand.numbers.find((nummer) => nummer.id === id) ?? null,
  });
  return { store, db, config, orchestrator, queue };
}

const mitNummer = ({ db }) => legeNummernAn(db, { numbers: [NEUE_NUMMER] });

async function angelegt({ db }) {
  const [nummer] = await nummernIn(db);
  const [auftrag] = await auftraegeIn(db);
  return { numberId: nummer?.id, jobId: auftrag?.id };
}

async function aufnehmen(t, umgebung) {
  const pruefprotokoll = [];
  const router = express.Router();
  router.use(
    makeOnboardRoutes({
      store: umgebung.store,
      mandantZuAnmeldung: mandantZuAnmeldungIn(umgebung.store),
      config: umgebung.config,
      audit: (aktion, _anfrage, detail) => pruefprotokoll.push([aktion, detail]),
      provisioning: umgebung.orchestrator,
      operatorAuth: operatorAuthPassThrough(),
    }),
  );
  const app = await startRouterApp(router);
  t.after(app.close);
  const antwort = await abrufMitFrist(`${app.base}/api/onboard`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tenantId: MANDANT }),
  });
  return { status: antwort.status, text: await antwort.text(), pruefprotokoll };
}

test("nummernauftrag: der eingereihte Auftrag nennt Nummer und Mandant, damit jeder Server ihn lesen kann", async (t) => {
  const umgebung = await aufbau(t);
  await mitNummer(umgebung);
  await umgebung.orchestrator.queueProvisioning(NUMMER, MANDANT);

  const eingereiht = [];
  await umgebung.queue.drain(({ payload }) => eingereiht.push(payload));

  assert.deepEqual(eingereiht, [{ numberId: NUMMER, tenantId: MANDANT }]);
});

test("nummernauftrag: die Aufnahme antwortet mit der Auftragskennung und schreibt sie ins Pruefprotokoll", async (t) => {
  const umgebung = await aufbau(t);

  const { status, text, pruefprotokoll } = await aufnehmen(t, umgebung);

  const { numberId, jobId } = await angelegt(umgebung);
  assert.equal(typeof jobId, "string");
  assert.equal(status, 200);
  assert.equal(
    text,
    JSON.stringify({
      tenantId: MANDANT,
      numberId,
      status: "provisioning",
      country: "DE",
      provisioning: "queued",
      jobId,
    }),
  );
  assert.deepEqual(pruefprotokoll.at(-1), ["onboard_queued", `tenant=${MANDANT} number=${numberId} job=${jobId}`]);
});

test("nummernauftrag: scheitert die Auftragsspur bei der Aufnahme, bleibt es bei 503, mit der Kennung persistence_failed", async (t) => {
  const umgebung = await aufbau(t, { auftragsspurScheitert: true });

  const { status, text, pruefprotokoll } = await aufnehmen(t, umgebung);

  assert.equal(status, 503);
  assert.equal(text, JSON.stringify({ error: "persistence_failed" }), "Kennung statt Satz");
  const aktionen = pruefprotokoll.map(([aktion]) => aktion);
  assert.deepEqual(aktionen, ["onboard_request"]);
});
