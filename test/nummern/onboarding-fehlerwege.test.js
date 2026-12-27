import assert from "node:assert/strict";
import { test } from "node:test";

import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { fakeBilling, fakeProvisioner } from "../helpers.js";
import { nummerZumKaufen } from "./kauf-hilfen.js";

const ARGS = { countryCode: "US", connectionId: "conn_1" };
const KUNDE = "cus_fehlerwege";
const ZAHLUNGSMITTEL = "pm_fehlerwege";
const NUMMER = "num_fehlerwege";

async function mitNummer() {
  return nummerZumKaufen({ numberId: NUMMER, country: "DE" });
}

async function angelegt() {
  const umgebung = await mitNummer();
  await umgebung.store.setTenantStripe("t_user1", { customerId: KUNDE, paymentMethodId: ZAHLUNGSMITTEL, paymentMethodType: "card" });
  return umgebung;
}

const STUMM = { log() {}, warn() {} };

const FEHLSCHLAEGE = [
  ["einen Text", "registrierung-text-fehler"],
  ["einen Error", new Error("registrierung-meldung")],
];

for (const [fall, fehler] of FEHLSCHLAEGE) {
  test(`Wirft die Registrierung nach dem Kauf ${fall}, bleibt die gekaufte Nummer aktiv, ohne Registrierungs-Kennung`, async () => {
    const { kaufen, nummer } = await angelegt();
    const sipRegistrar = {
      async ensureRegistration() {
        throw fehler;
      },
    };

    await kaufen({ provisioner: fakeProvisioner(), logger: STUMM, sipRegistrar, opts: ARGS });

    const gekauft = await nummer();
    assert.equal(gekauft.status, NUMBER_STATUS.ACTIVE);
    assert.equal(gekauft.providerAgentPhoneNumberId ?? null, null);
  });
}

for (const [fall, angelegtNeu] of [["neu angelegt", true], ["schon vorhanden", false]]) {
  test(`Gelingt die Registrierung (${fall}), ist die Nummer aktiv und trägt die Registrierungs-Kennung`, async () => {
    const { kaufen, nummer } = await angelegt();
    const sipRegistrar = { ensureRegistration: async () => ({ phoneNumberId: "phnum_a", angelegt: angelegtNeu }) };

    await kaufen({ provisioner: fakeProvisioner(), logger: STUMM, sipRegistrar, opts: ARGS });

    const gekauft = await nummer();
    assert.equal(gekauft.status, NUMBER_STATUS.ACTIVE);
    assert.equal(gekauft.providerAgentPhoneNumberId, "phnum_a");
  });
}

test("Mandant ohne Zahlungsmittel: Nummer wird aktiv, ohne Reservierung oder Abbuchung", async () => {
  const { kaufen, nummer } = await mitNummer();
  const provisioner = fakeProvisioner();
  const billing = fakeBilling();

  await kaufen({ provisioner, billing, opts: ARGS }).catch(() => {});

  assert.equal((await nummer()).status, NUMBER_STATUS.ACTIVE, "der Nummernkauf haengt nicht an einem hinterlegten Zahlungsmittel");
  assert.deepEqual(billing.log, []);
  assert.equal(provisioner.orderCalls.length, 1);
});

test("Kauf ohne Abrechnung braucht kein Zahlungsmittel: Nummer wird aktiv", async () => {
  const { kaufen, nummer } = await mitNummer();

  await kaufen({ provisioner: fakeProvisioner(), opts: ARGS });

  assert.equal((await nummer()).status, NUMBER_STATUS.ACTIVE);
});
