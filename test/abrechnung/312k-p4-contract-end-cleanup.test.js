import test from "node:test";
import assert from "node:assert/strict";
import { runContractEndCleanupSweep } from "../../src/billing/eingang.ts";
import { nummernFreigabe } from "../../src/nummern/eingang.ts";
import { makeWorkosManagement } from "../../src/kundenkonto/eingang.ts";
import { fakeProvisioner } from "../helpers.js";
import { speicherMitNummern } from "../helpers/nummern-in-datenbank.js";
import { antwortetNie, mitKurzerFrist } from "../gemeinsam/kurze-antwortfrist.mjs";
import { pruefeNaht } from "../gemeinsam/naht-frist.mjs";

const WORKOS_SECRET = "sk_workos_mgmt_should_never_leak";
const STUMM = { log: () => {}, warn: () => {} };
const AUDIT = { record: async () => {} };

const nummerVon = (tenantId) => ({ id: `num_${tenantId}`, tenantId, status: "active", provider: "telnyx", providerNumberId: `ext_${tenantId}`, e164: `+49305550007${tenantId.length}` });

async function vertragsendeOffen(zustandJeKunde) {
  const kunden = Object.keys(zustandJeKunde);
  const welt = await speicherMitNummern({ nummern: kunden.map(nummerVon) });
  for (const [tenantId, zustand] of Object.entries(zustandJeKunde)) {
    await welt.store.setTenantSubscription(tenantId, { dauerhaft: true, zustand });
    await welt.store.setContractEndCleanupPending(tenantId, { numberReleasePending: true });
  }
  const offen = async () => (await welt.store.tenantsPendingContractEndCleanup()).map(({ id }) => id);
  const nummernStatus = () => Promise.all(kunden.map(async (tenantId) => (await welt.nummernzeile(`num_${tenantId}`)).status));
  return { ...welt, offen, nummernStatus };
}

test("Trifft der Aufräumlauf nach dem Vertragsende auf Kunden, deren Abo wieder läuft oder nur auf Zahlung wartet, behalten sie ihre Nummer, und es ist nichts mehr freizugeben", async () => {
  const { store, offen, nummernStatus } = await vertragsendeOffen({ t_aktiv: "aktiv", t_zahlung_offen: "zahlung_offen" });
  assert.deepEqual((await offen()).toSorted(), ["t_aktiv", "t_zahlung_offen"], "Testaufbau: beide Freigaben sind vorgemerkt");
  const provisioner = fakeProvisioner();

  await runContractEndCleanupSweep({ store, numberProvisioner: provisioner, nummernFreigabe, auditStore: AUDIT, logger: STUMM });

  assert.deepEqual(provisioner.log, [], "an den Anbieter geht keine Anfrage");
  assert.deepEqual(await nummernStatus(), ["active", "active"]);
  assert.deepEqual(await offen(), []);
});

const WORKOS_CFG = {
  auth: { workosApiBase: "https://api.workos.test", workosManagementApiKey: WORKOS_SECRET },
};

const NUTZER_PRUEFEN_FRIST_MS = 10_000;

test("WorkOS-Fristen: antwortet WorkOS auf die Nutzerprüfung nicht, bricht userExists nach 10 Sekunden ab", async () => {
  const workos = makeWorkosManagement(WORKOS_CFG, { _fetch: antwortetNie });

  const fristen = await mitKurzerFrist(() =>
    assert.rejects(workos.userExists("user_01ABC"), { name: "TimeoutError" }),
  );

  assert.deepEqual(fristen, [NUTZER_PRUEFEN_FRIST_MS]);
});

test("WorkOS: ohne eingereichtes fetch geht die Prüfung mit Frist hinaus", async () => {
  await pruefeNaht(() => makeWorkosManagement(WORKOS_CFG).userExists("user_01ABC"), [NUTZER_PRUEFEN_FRIST_MS]);
});

test("WorkOS-Fristen: antwortet WorkOS auf das Löschen eines Logins nicht, bricht deleteUser nach 10 Sekunden ab", async () => {
  const workos = makeWorkosManagement(WORKOS_CFG, { _fetch: antwortetNie });

  const fristen = await mitKurzerFrist(() =>
    assert.rejects(workos.deleteUser("user_01ABC"), { name: "TimeoutError" }),
  );

  assert.deepEqual(fristen, [NUTZER_PRUEFEN_FRIST_MS]);
});

test("Ohne Nummern-Anbieter bleibt die Freigabe nach dem Vertragsende offen, der nächste Lauf holt sie nach", async () => {
  const { store, offen, nummernStatus } = await vertragsendeOffen({ t_beendet: "beendet" });

  await runContractEndCleanupSweep({ store, numberProvisioner: null, nummernFreigabe, auditStore: AUDIT, logger: STUMM });

  assert.deepEqual(await offen(), ["t_beendet"]);
  assert.deepEqual(await nummernStatus(), ["active"]);
});

test("Sind die Nummern beim Vertragsende nicht lesbar, bricht der Lauf nicht ab, und die Freigabe bleibt offen", async () => {
  const { store, db, offen } = await vertragsendeOffen({ t_beendet: "beendet" });
  await db.exec("ALTER TABLE number RENAME TO number_weg");
  try {
    await runContractEndCleanupSweep({ store, numberProvisioner: fakeProvisioner(), nummernFreigabe, auditStore: AUDIT, logger: STUMM });
  } finally {
    await db.exec("ALTER TABLE number_weg RENAME TO number");
  }

  assert.deepEqual(await offen(), ["t_beendet"]);
});
