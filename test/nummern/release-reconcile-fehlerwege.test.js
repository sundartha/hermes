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
const GROSSE_DECKE = 50;
const NOT_FOUND = 404;
const NUMMER_AKTIV = "active";

const konfiguration = () =>
  withConfigNamespaces({ provisioningEnabled: true, maxNumbers: GROSSE_DECKE, maxNumbersPerTenant: 1, paymentEnabled: true });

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

const logSenke = () => {
  const warns = [];
  const logs = [];
  return {
    warns,
    logs,
    logger: { log: (text) => logs.push(text), warn: (text) => warns.push(text), error() {} },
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

function schreibenDerFreigabeScheitert({ db }, meldung) {
  return db.exec(`
    CREATE FUNCTION test_freigabe_scheitert() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN RAISE EXCEPTION '${meldung}'; END $$;
    CREATE TRIGGER test_freigabe_scheitert BEFORE UPDATE ON number
      FOR EACH ROW WHEN (NEW.id = '${ALT_ID}' AND NEW.status = 'released') EXECUTE FUNCTION test_freigabe_scheitert();`);
}

async function tausche({ store }, beiFreigabe) {
  const audit = auditSenke();
  const protokoll = logSenke();
  const [eintrag] = await runNummerntausch({
    store,
    config: konfiguration(),
    numberProvisioning: () => attrappe(beiFreigabe),
    sipRegistrar: registrierer(),
    inboundTrunkSchreiber: null,
    audit,
    logger: protokoll.logger,
  });
  return { ergebnis: eintrag.ergebnis, audit, protokoll };
}

const alteNummer = async ({ store }) => (await store.nummernbildVon(TENANT)).numbers.find((nummer) => nummer.id === ALT_ID);

test("Provider wirft einen String: freigabe_fehlgeschlagen, Audit provider_error, der Log nennt den String", async () => {
  const welt = await mandantMitAlterNummer();
  const { ergebnis, audit, protokoll } = await tausche(welt, async () => {
    throw "netzwerk-weg";
  });
  assert.equal(ergebnis, "freigabe_fehlgeschlagen");
  assert.deepEqual(audit.eintraege.map((e) => e.detail), [`number=${ALT_ID} grund=provider_error`]);
  assert.ok(protokoll.warns.some((w) => w.includes(`number=${ALT_ID}`) && w.includes("netzwerk-weg")));
  assert.equal((await alteNummer(welt)).status, NUMMER_AKTIV);
});

test("Provider wirft null: freigabe_fehlgeschlagen ohne Absturz, Audit provider_error", async () => {
  const welt = await mandantMitAlterNummer();
  const { ergebnis, audit } = await tausche(welt, async () => {
    throw null;
  });
  assert.equal(ergebnis, "freigabe_fehlgeschlagen");
  assert.deepEqual(audit.eintraege.map((e) => e.detail), [`number=${ALT_ID} grund=provider_error`]);
  assert.equal((await alteNummer(welt)).status, NUMMER_AKTIV);
});

test("Provider wirft ein Error mit Status 500: freigabe_fehlgeschlagen, der Log nennt die Meldung", async () => {
  const welt = await mandantMitAlterNummer();
  const { ergebnis, protokoll } = await tausche(welt, async () => {
    throw Object.assign(new Error("HTTP 500 kaputt"), { providerStatus: 500 });
  });
  assert.equal(ergebnis, "freigabe_fehlgeschlagen");
  assert.ok(protokoll.warns.some((w) => w.includes(`number=${ALT_ID}`) && w.includes("HTTP 500 kaputt")));
});

test("Provider wirft ein Nicht-Error-Objekt mit providerStatus 404: bereits weg, die Freigabe wird ausgefuehrt", async () => {
  const welt = await mandantMitAlterNummer();
  const { ergebnis, audit, protokoll } = await tausche(welt, async () => {
    throw { providerStatus: NOT_FOUND };
  });
  assert.equal(ergebnis, "getauscht");
  assert.equal((await alteNummer(welt)).status, "released");
  assert.ok(protokoll.warns.some((w) => w.includes("bereits weg") && w.includes(`number=${ALT_ID}`)));
  assert.deepEqual(audit.eintraege.map((e) => e.action), ["did_released"]);
});

test("Provider wirft ein Nicht-Error-Objekt mit anderem providerStatus: freigabe_fehlgeschlagen", async () => {
  const welt = await mandantMitAlterNummer();
  const { ergebnis, audit } = await tausche(welt, async () => {
    throw { providerStatus: 503 };
  });
  assert.equal(ergebnis, "freigabe_fehlgeschlagen");
  assert.deepEqual(audit.eintraege.map((e) => e.detail), [`number=${ALT_ID} grund=provider_error`]);
});

test("Schreiben der Freigabe in die Datenbank scheitert: Audit store_mutation_nach_delete, der Log nennt den Grund", async () => {
  const welt = await mandantMitAlterNummer();
  const { ergebnis, audit, protokoll } = await tausche(welt, () => schreibenDerFreigabeScheitert(welt, "platte-voll"));
  assert.equal(ergebnis, "freigabe_fehlgeschlagen");
  assert.deepEqual(audit.eintraege.map((e) => e.detail), [`number=${ALT_ID} grund=store_mutation_nach_delete`]);
  assert.ok(protokoll.warns.some((w) => w.includes("NACH provider-delete") && w.includes("platte-voll")));
});

test("Scheitert das Schreiben der Freigabe in die Datenbank, nennt der Log dessen Meldung", async () => {
  const welt = await mandantMitAlterNummer();
  const { ergebnis, protokoll } = await tausche(welt, () => schreibenDerFreigabeScheitert(welt, "sperre-verloren"));
  assert.equal(ergebnis, "freigabe_fehlgeschlagen");
  assert.ok(protokoll.warns.some((w) => w.includes("NACH provider-delete") && w.includes("sperre-verloren")));
});

test("Nummer verschwindet zwischen Provider-Delete und Store-Mutation: getauscht ohne Warnung", async () => {
  const welt = await mandantMitAlterNummer();
  const { ergebnis, audit, protokoll } = await tausche(welt, async () => {
    await welt.db.query("DELETE FROM number WHERE id = $1", [ALT_ID]);
  });
  assert.equal(ergebnis, "getauscht");
  assert.deepEqual(audit.eintraege.map((e) => e.action), ["did_released"]);
  assert.deepEqual(protokoll.warns, []);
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

test("Erfolgreiche Freigabe: Audit-detail nennt Nummer-ID und Provider-ID, der Log Nummer und Mandant", async () => {
  const welt = await mandantMitAlterNummer();
  const { ergebnis, audit, protokoll } = await tausche(welt, async () => {});
  assert.equal(ergebnis, "getauscht");
  assert.equal(audit.eintraege[0].detail, `number=${ALT_ID} provider=${ALT_ANBIETER_ID}`);
  assert.ok(protokoll.logs.some((l) => l.includes(`number=${ALT_ID}`) && l.includes(`tenant=${TENANT}`)));
});
