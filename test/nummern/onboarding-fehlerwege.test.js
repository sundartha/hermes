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

function protokoll() {
  const zeilen = { log: [], warn: [] };
  return { zeilen, logger: { log: (zeile) => zeilen.log.push(zeile), warn: (zeile) => zeilen.warn.push(zeile) } };
}

test("Registrierung wirft einen Text: Warnung nennt den Text, die Nummer bleibt aktiv", async () => {
  const { kaufen, nummer, numberId } = await angelegt();
  const { zeilen, logger } = protokoll();
  const sipRegistrar = {
    async ensureRegistration() {
      throw "registrierung-text-fehler";
    },
  };

  await kaufen({ provisioner: fakeProvisioner(), logger, sipRegistrar, opts: ARGS });

  assert.equal((await nummer()).status, NUMBER_STATUS.ACTIVE);
  assert.equal(
    zeilen.warn.some((zeile) =>
      zeile.includes(`[el-registrierung] FEHLGESCHLAGEN number=${numberId}: registrierung-text-fehler - DID bleibt nutzbar`),
    ),
    true,
  );
});

test("Registrierung wirft einen Error: Warnung nennt dessen Meldung", async () => {
  const { kaufen, numberId } = await angelegt();
  const { zeilen, logger } = protokoll();
  const sipRegistrar = {
    async ensureRegistration() {
      throw new Error("registrierung-meldung");
    },
  };

  await kaufen({ provisioner: fakeProvisioner(), logger, sipRegistrar, opts: ARGS });

  assert.equal(zeilen.warn.length, 1);
  assert.match(zeilen.warn[0], new RegExp(`number=${numberId}: registrierung-meldung - DID`));
});

test("Registrierung gelingt neu angelegt: Log nennt angelegt=true", async () => {
  const { kaufen, nummer, numberId } = await angelegt();
  const { zeilen, logger } = protokoll();
  const sipRegistrar = { ensureRegistration: async () => ({ phoneNumberId: "phnum_a", angelegt: true }) };

  await kaufen({ provisioner: fakeProvisioner(), logger, sipRegistrar, opts: ARGS });

  assert.deepEqual(zeilen.log, [`[el-registrierung] number=${numberId} angelegt=true`]);
  assert.equal((await nummer()).providerAgentPhoneNumberId, "phnum_a");
});

test("Registrierung gelingt schon vorhanden: Log nennt angelegt=false", async () => {
  const { kaufen, numberId } = await angelegt();
  const { zeilen, logger } = protokoll();
  const sipRegistrar = { ensureRegistration: async () => ({ phoneNumberId: "phnum_b", angelegt: false }) };

  await kaufen({ provisioner: fakeProvisioner(), logger, sipRegistrar, opts: ARGS });

  assert.deepEqual(zeilen.log, [`[el-registrierung] number=${numberId} angelegt=false`]);
});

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
