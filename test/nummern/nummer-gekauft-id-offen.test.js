import { test } from "node:test";
import assert from "node:assert/strict";

import { mitKurzerFrist } from "../gemeinsam/kurze-antwortfrist.mjs";
import { withFetch } from "../helpers.js";
import {
  BESTELLANTWORT,
  NUMMERNAUFLOESUNG,
  telnyxMitBestellungen,
} from "../helpers/telnyx-bestellungen.js";

process.env.TELNYX_API_BASE = "https://telnyx.test";
process.env.TELNYX_API_KEY = "KEYtest-gekauft-id-offen";

const { numberProvisioning } = await import("../../src/telephony/registry.ts");
const { handleProvisionJob } = await import("../../src/worker/provisioning.ts");
const { oeffneFassadeAufPglite } = await import("../pg-helpers.js");
const { speicher } = await oeffneFassadeAufPglite();
const { NUMBER_STATUS } = speicher;

const E164 = "+12025550100";
const GEKAUFTE_NUMMERN_ID = "pn_gekauft";
const ARGS = { countryCode: "US", connectionId: "conn_1" };
const TENANT = "t_user1";

async function seedRequested() {
  const state = speicher.load();
  if (!state.tenants.some((t) => t.id === TENANT)) state.tenants.push({ id: TENANT, status: "active" });
  const numberId = `num_${state.numbers.length + 1}`;
  state.numbers.push({
    id: numberId,
    e164: null,
    tenantId: TENANT,
    provider: "telnyx",
    country: "US",
    language: "en",
    status: NUMBER_STATUS.PROVISIONING,
    providerNumberId: null,
  });
  return { state, numberId };
}

const nummerVon = (state, numberId) => state.numbers.find((n) => n.id === numberId);

async function provisioniere(telnyx, { state, numberId }) {
  const logs = [];
  const logger = { log: (msg) => logs.push(msg), warn: (msg) => logs.push(msg) };
  let fehler;
  await mitKurzerFrist(() =>
    withFetch(telnyx.fetchImpl, async () => {
      try {
        await handleProvisionJob(state, { payload: { numberId } }, { provisioner: numberProvisioning(), logger, opts: ARGS });
      } catch (err) {
        fehler = err;
      }
    }),
  );
  return { fehler, logs };
}

test("Kauf ok, Nummern-ID nicht auflösbar: der nächste Anstoß übernimmt die Bestellung über die Kundenreferenz, kein zweiter Kauf", async () => {
  const seed = await seedRequested();
  const telnyx = telnyxMitBestellungen({ e164: E164, providerNumberId: GEKAUFTE_NUMMERN_ID });
  telnyx.nummernaufloesung = NUMMERNAUFLOESUNG.HAENGT;
  const erster = await provisioniere(telnyx, seed);
  assert.equal(nummerVon(seed.state, seed.numberId).status, NUMBER_STATUS.PROVISIONING, "eine angenommene Bestellung ohne aufgelöste Nummern-ID lässt die Nummer in Einrichtung");
  assert.ok(!erster.logs.some((zeile) => zeile.includes("KEYtest-gekauft-id-offen")));

  telnyx.nummernaufloesung = NUMMERNAUFLOESUNG.OK;
  const { fehler } = await provisioniere(telnyx, seed);

  assert.equal(fehler, undefined, String(fehler?.message));
  assert.equal(telnyx.bestellungen.length, 1, "der nächste Anstoß kauft nicht ein zweites Mal");
  const nummer = nummerVon(seed.state, seed.numberId);
  assert.equal(nummer.status, NUMBER_STATUS.ACTIVE, "der nächste Anstoß übernimmt die gefundene Bestellung");
  assert.equal(nummer.e164, E164);
  assert.equal(nummer.providerNumberId, GEKAUFTE_NUMMERN_ID);
});

test("Auftrag: fachlich abgelehnter Kauf bleibt ein Kauffehler -> failed", async () => {
  const seed = await seedRequested();
  const telnyx = telnyxMitBestellungen({ e164: E164 });
  telnyx.bestellantwort = BESTELLANTWORT.ABGELEHNT;
  const { fehler } = await provisioniere(telnyx, seed);

  assert.match(fehler.message, /422/, fehler.message);
  assert.equal(nummerVon(seed.state, seed.numberId).status, NUMBER_STATUS.FAILED);
});
