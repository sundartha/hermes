import { test } from "node:test";
import assert from "node:assert/strict";
import { releaseTenantNumbersOnErase } from "../../src/nummern/eingang.ts";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { PROVIDER } from "../../src/begriffe/nummern-vergabe.ts";
import { fakeProvisioner, fakeSipRegistrar } from "../helpers.js";
import { speicherMitNummern } from "../helpers/nummern-in-datenbank.js";

const fakeAudit = () => ({
  records: [],
  record(entry) {
    this.records.push(entry);
    return Promise.resolve();
  },
});
const fakeLogger = () => ({ log: () => {}, warn: () => {} });

const E164 = "+493012345";
const nummer = (over = {}) => ({
  id: "n1",
  tenantId: "t1",
  status: NUMBER_STATUS.ACTIVE,
  provider: PROVIDER.TELNYX,
  providerNumberId: "ext_1",
  e164: E164,
  providerAgentPhoneNumberId: "phnum_freigabe_test",
  ...over,
});

const freigeben = ({ store }, { provisioner = fakeProvisioner(), audit = fakeAudit(), sipRegistrar } = {}) =>
  releaseTenantNumbersOnErase({ store, provisioner, audit, logger: fakeLogger(), sipRegistrar, tenantId: "t1" });

test("F1: Freigabe mit Registrierung -> genau EIN Loeschversuch, Nummer released, Feld geleert", async () => {
  const welt = await speicherMitNummern({ nummern: [nummer()] });
  const sipRegistrar = fakeSipRegistrar();
  const result = await freigeben(welt, { sipRegistrar });
  assert.equal(result.released, 1);
  assert.equal(result.aborted, 0);
  assert.deepEqual(sipRegistrar.removeCalls, ["phnum_freigabe_test"], "genau EIN Loeschversuch, mit der richtigen Kennung");
  const zeile = await welt.nummernzeile("n1");
  assert.equal(zeile.status, NUMBER_STATUS.RELEASED);
  assert.equal(zeile.provider_agent_phone_number_id, null, "Kennung geleert - keine Zeile zeigt auf eine geloeschte Registrierung");
});

test("F2: EL-Loeschversuch schlaegt fehl -> Freigabe laeuft trotzdem durch, keine zusaetzliche Audit-Zeile", async () => {
  const welt = await speicherMitNummern({ nummern: [nummer()] });
  const audit = fakeAudit();
  const sipRegistrar = fakeSipRegistrar({
    removeRegistration: async () => ({ accepted: false, status: 500 }),
  });
  const result = await freigeben(welt, { audit, sipRegistrar });
  assert.equal(result.released, 1, "die Freigabe zaehlt trotz EL-Fehlschlag als released");
  assert.equal(result.aborted, 0, "kein neuer Abbruchgrund");
  assert.equal((await welt.nummernzeile("n1")).status, NUMBER_STATUS.RELEASED);
  assert.equal(audit.records.length, 1, "GENAU die eine Audit-Zeile der Freigabe selbst - keine zweite fuer den EL-Fehlschlag");
});

test("F3: E1-Riegel (plattform-gebunden) -> HOLD, 0 EL-Loeschversuche, 0 Telnyx-Releases", async () => {
  const welt = await speicherMitNummern({ nummern: [nummer()], bindungen: [{ id: "pnu_1", e164: E164 }] });
  const sipRegistrar = fakeSipRegistrar();
  const provisioner = fakeProvisioner();
  const result = await freigeben(welt, { provisioner, sipRegistrar });
  assert.equal(result.released, 0);
  assert.equal(result.aborted, 1, "HOLD zaehlt als abgebrochen");
  assert.equal(sipRegistrar.removeCalls.length, 0, "0 EL-Loeschversuche - der Riegel greift VOR jedem Anbieter-Kontakt");
  assert.ok(!provisioner.log.some((zeile) => zeile.startsWith("release")), "0 Telnyx-Releases");
  assert.equal((await welt.nummernzeile("n1")).status, NUMBER_STATUS.ACTIVE, "die Nummer bleibt aktiv");
});

test("F4: Positiv-Kontrolle - ungebundene Nummer ohne Registrierung -> Freigabe wie im Bestand, 0 EL-Aufrufe", async () => {
  const welt = await speicherMitNummern({ nummern: [nummer({ providerAgentPhoneNumberId: null })] });
  const sipRegistrar = fakeSipRegistrar();
  const result = await freigeben(welt, { sipRegistrar });
  assert.equal(result.released, 1);
  assert.equal(sipRegistrar.removeCalls.length, 0, "kein Loeschversuch ohne Kennung");
  assert.equal((await welt.nummernzeile("n1")).status, NUMBER_STATUS.RELEASED);
});

test("Positiv-Kontrolle: sipRegistrar NICHT injiziert -> Freigabe byte-identisch zum Bestand", async () => {
  const welt = await speicherMitNummern({ nummern: [nummer()] });
  const result = await freigeben(welt);
  assert.equal(result.released, 1);
  assert.equal((await welt.nummernzeile("n1")).status, NUMBER_STATUS.RELEASED);
});
