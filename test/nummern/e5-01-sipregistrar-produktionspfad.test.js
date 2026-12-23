import test from "node:test";
import assert from "node:assert/strict";
import { runContractEndCleanupSweep } from "../../src/billing/eingang.ts";
import { nummernFreigabe } from "../../src/nummern/eingang.ts";
import { sipRegistrarWennAktiv } from "../../src/elevenlabs/nummern-registrierung.ts";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { PROVIDER } from "../../src/begriffe/nummern-vergabe.ts";
import { fakeProvisioner, fakeSipRegistrar } from "../helpers.js";
import { speicherMitNummern } from "../helpers/nummern-in-datenbank.js";
import { KUNDENZUSTAND } from "../../src/begriffe/abrechnung.ts";

const TENANT = "t_e5_01";

const fakeAudit = () => ({
  records: [],
  record(entry) {
    this.records.push(entry);
    return Promise.resolve();
  },
});
const fakeLogger = () => ({ log: () => {}, warn: () => {} });

async function beendeterMandantMitNummer() {
  const welt = await speicherMitNummern({
    nummern: [
      {
        id: "n1",
        tenantId: TENANT,
        status: NUMBER_STATUS.ACTIVE,
        provider: PROVIDER.TELNYX,
        providerNumberId: "ext_1",
        e164: "+493099999",
        providerAgentPhoneNumberId: "phnum_e5_01",
      },
    ],
  });
  await welt.store.setTenantSubscription(TENANT, { dauerhaft: true, zustand: KUNDENZUSTAND.BEENDET });
  await welt.store.setContractEndCleanupPending(TENANT, { numberReleasePending: true });
  return welt;
}

const freigabeOffen = async ({ store }) => (await store.tenantsPendingContractEndCleanup()).some((tenant) => tenant.id === TENANT);

test("E5-01: der Vertragsende-Lauf reicht sipRegistrar an die Freigabe durch - genau EIN Loeschversuch mit der richtigen Kennung", async () => {
  const welt = await beendeterMandantMitNummer();
  const sipRegistrar = fakeSipRegistrar();

  await runContractEndCleanupSweep({
    store: welt.store,
    numberProvisioner: fakeProvisioner(),
    nummernFreigabe,
    auditStore: fakeAudit(),
    logger: fakeLogger(),
    sipRegistrar,
  });

  assert.equal(await freigabeOffen(welt), false);
  assert.equal((await welt.nummernzeile("n1")).status, NUMBER_STATUS.RELEASED);
  assert.deepEqual(
    sipRegistrar.removeCalls,
    ["phnum_e5_01"],
    "der Produktionsaufrufer gibt die EL-Registrierung ueber denselben Release-Kern zurueck",
  );
});

test("E5-01 Positiv-Kontrolle: Vertragsende-Lauf OHNE sipRegistrar -> Freigabe byte-identisch zum Bestand, 0 EL-Aufrufe", async () => {
  const welt = await beendeterMandantMitNummer();

  await runContractEndCleanupSweep({
    store: welt.store,
    numberProvisioner: fakeProvisioner(),
    nummernFreigabe,
    auditStore: fakeAudit(),
    logger: fakeLogger(),
  });

  assert.equal(await freigabeOffen(welt), false);
  assert.equal((await welt.nummernzeile("n1")).status, NUMBER_STATUS.RELEASED, "Freigabe laeuft unveraendert - der EL-Schritt ist rein additiv");
});

const BASE_CONFIG = {
  provisioning: { provisioningEnabled: true },
  voice: { elevenLabsOutbound: { apiKey: "k", agentId: "a" } },
};

test("sipRegistrarWennAktiv: Dreifach-Gate AN -> liefert einen Registrar (ensureRegistration/removeRegistration)", () => {
  const registrar = sipRegistrarWennAktiv(BASE_CONFIG);
  assert.ok(registrar, "Registrar wurde konstruiert");
  assert.equal(typeof registrar.ensureRegistration, "function");
  assert.equal(typeof registrar.removeRegistration, "function");
});

test("sipRegistrarWennAktiv: PROVISIONING_ENABLED aus -> undefined (kein Registrar)", () => {
  const cfg = { ...BASE_CONFIG, provisioning: { provisioningEnabled: false } };
  assert.equal(sipRegistrarWennAktiv(cfg), undefined);
});

