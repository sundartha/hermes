import assert from "node:assert/strict";
import { test } from "node:test";

import { nummerAendern, nummerEinfuegen } from "../helpers/nummern-in-datenbank.js";
import { makePgTestStore, legeMandantAn } from "../pg-helpers.js";
import { runNummerntausch } from "../../src/nummern/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

const TENANT = "t_freigabe_fehler";
const ALT_ID = `num_${TENANT}`;
const ALT_ANBIETER_ID = `pnum_alt_${TENANT}`;
const ALT_E164 = "+4915799990010";
const NEU_E164 = "+12025550300";
const NUMMER_AKTIV = "active";

const konfiguration = () =>
  withConfigNamespaces({ provisioningEnabled: true, maxNumbersPerTenant: 1, paymentEnabled: true });

function attrappe(beiFreigabe) {
  return {
    async searchNumbers() {
      return [{ e164: NEU_E164 }];
    },
    async bestellungenZurReferenz() {
      return [];
    },
    async orderNumber({ e164 }) {
      return { e164, providerNumberId: "pnum_neu" };
    },
    releaseNumber: beiFreigabe,
  };
}

const registrierer = () => ({
  ensureRegistration: async ({ numberId }) => ({ phoneNumberId: `phnum_${numberId}`, angelegt: true }),
  removeRegistration: async () => {},
});

const auditSenke = () => {
  const eintraege = [];
  return {
    eintraege,
    async record(eintrag) {
      eintraege.push(eintrag);
    },
  };
};

async function mandantMitAlterNummer() {
  const { store, db } = await makePgTestStore();
  await legeMandantAn(store, TENANT);
  await nummerEinfuegen(db, {
    id: ALT_ID,
    tenantId: TENANT,
    e164: ALT_E164,
    status: NUMMER_AKTIV,
    providerNumberId: ALT_ANBIETER_ID,
    country: "DE",
  });
  await store.init();
  return { store, db };
}

async function tausche({ store }, beiFreigabe) {
  const audit = auditSenke();
  const [eintrag] = await runNummerntausch({
    store,
    config: konfiguration(),
    numberProvisioning: () => attrappe(beiFreigabe),
    sipRegistrar: registrierer(),
    inboundTrunkSchreiber: null,
    audit,
    logger: { log() {}, warn() {}, error() {} },
  });
  return { ergebnis: eintrag.ergebnis, audit };
}

const alteNummer = async ({ store }) => (await store.nummernbildVon(TENANT)).numbers.find((nummer) => nummer.id === ALT_ID);

test("Provider wirft null: freigabe_fehlgeschlagen ohne Absturz, Audit provider_error", async () => {
  const welt = await mandantMitAlterNummer();
  const { ergebnis, audit } = await tausche(welt, async () => {
    throw null;
  });
  assert.equal(ergebnis, "freigabe_fehlgeschlagen");
  assert.deepEqual(audit.eintraege.map((e) => e.detail), [`number=${ALT_ID} grund=provider_error`]);
  assert.equal((await alteNummer(welt)).status, NUMMER_AKTIV);
});

test("Nummer verschwindet zwischen Provider-Delete und Store-Mutation: getauscht", async () => {
  const welt = await mandantMitAlterNummer();
  const { ergebnis, audit } = await tausche(welt, async () => {
    await welt.db.query("DELETE FROM number WHERE id = $1", [ALT_ID]);
  });
  assert.equal(ergebnis, "getauscht");
  assert.deepEqual(audit.eintraege.map((e) => e.action), ["did_released"]);
});

test("Nummer ist zwischen Provider-Delete und Store-Mutation nicht mehr aktiv: Status bleibt, getauscht", async () => {
  const welt = await mandantMitAlterNummer();
  const { ergebnis, audit } = await tausche(welt, async () => {
    await nummerAendern(welt.db, { id: ALT_ID, tenantId: TENANT, status: "provisioning" });
  });
  assert.equal(ergebnis, "getauscht");
  assert.equal((await alteNummer(welt)).status, "provisioning");
  assert.deepEqual(audit.eintraege.map((e) => e.action), ["did_released"]);
});

test("Erfolgreiche Freigabe: der Audit-Eintrag nennt Nummer und Kennung beim Anbieter", async () => {
  const welt = await mandantMitAlterNummer();
  const { ergebnis, audit } = await tausche(welt, async () => {});
  assert.equal(ergebnis, "getauscht");
  assert.deepEqual(
    audit.eintraege.map(({ action, detail }) => [action, detail]),
    [["did_released", `number=${ALT_ID} provider=${ALT_ANBIETER_ID}`]],
  );
});
