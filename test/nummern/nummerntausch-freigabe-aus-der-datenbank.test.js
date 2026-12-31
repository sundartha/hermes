import assert from "node:assert/strict";
import { test } from "node:test";

import { runNummerntausch } from "../../src/nummern/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { liestNur, stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { nummerEinfuegen, tauschspurEinfuegen } from "../helpers/nummern-in-datenbank.js";
import { makePgStoreMitSperre, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const GRENZE = { timeout: 20_000 };
const KUNDE = "t_tausch_freigabe";
const ALT_ID = "num_tausch_freigabe_alt";
const ERSATZ_ID = "num_tausch_freigabe_ersatz";
const ALT_E164 = "+4915799990088";
const ERSATZ_E164 = "+12025550188";
const ALT_BEIM_ANBIETER = "pn_tausch_freigabe_alt";
const REGISTRIERUNG_VON_A = "phnum_von_server_a";
const ANGELEGT_AM = "2026-12-01T10:00:00.000Z";

const MANDANT_SETZEN = "SELECT set_config('app.current_tenant', $1, false)";
const KUNDE_ANLEGEN = "INSERT INTO tenant (id, status) VALUES ($1, 'active')";
const NUMMERN_DES_KUNDEN = "SELECT id, status, provider_agent_phone_number_id AS registrierung FROM number WHERE tenant_id = $1 ORDER BY id";
const ERSATZ_FALLEN_LASSEN = "UPDATE number SET status = 'failed' WHERE id = $1";

const konfiguration = () =>
  withConfigNamespaces({ provisioningEnabled: true, maxNumbersPerTenant: 1, paymentEnabled: true });

function anbieter() {
  const spur = { suchen: 0, bestellungen: [], freigaben: [] };
  const provisioner = {
    async searchNumbers() {
      spur.suchen += 1;
      return [{ e164: ERSATZ_E164 }];
    },
    async bestellungenZurReferenz() {
      return [];
    },
    async orderNumber({ e164, customerReference }) {
      spur.bestellungen.push(customerReference);
      return { e164, providerNumberId: `pn_${customerReference}` };
    },
    async releaseNumber(kennung) {
      spur.freigaben.push(kennung);
    },
  };
  return { spur, provisioner };
}

function registrierer({ waehrendDerRegistrierung = async () => {} } = {}) {
  const registriert = [];
  return {
    registriert,
    async ensureRegistration({ numberId }) {
      registriert.push(numberId);
      await waehrendDerRegistrierung();
      return { phoneNumberId: `phnum_${numberId}`, angelegt: true };
    },
    async removeRegistration() {},
  };
}

function nacheinander(db) {
  let letzte = Promise.resolve();
  return {
    withClient: (arbeit) => {
      const lauf = letzte.then(() => arbeit(db));
      letzte = lauf.catch(() => {});
      return lauf;
    },
  };
}

async function serverStarten(runner) {
  const store = makePgStoreMitSperre(runner);
  await store.init();
  return {
    tausche: async (provisioner, sipRegistrar) => {
      const eintraege = await runNummerntausch({
        store,
        config: konfiguration(),
        numberProvisioning: () => provisioner,
        sipRegistrar,
        inboundTrunkSchreiber: null,
        audit: { record: async () => {} },
        logger: { log: () => {}, warn: () => {}, error: () => {} },
      });
      return eintraege.map(({ ergebnis }) => ergebnis);
    },
  };
}

async function abgebrochenerTausch(t, { registrierung }) {
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const runner = nacheinander(db);
  await makePgStoreMitSperre(runner).init();
  await db.query(MANDANT_SETZEN, [KUNDE]);
  await db.query(KUNDE_ANLEGEN, [KUNDE]);
  await nummerEinfuegen(db, { id: ALT_ID, tenantId: KUNDE, e164: ALT_E164, country: "DE", providerNumberId: ALT_BEIM_ANBIETER });
  await nummerEinfuegen(db, {
    id: ERSATZ_ID,
    tenantId: KUNDE,
    e164: ERSATZ_E164,
    country: "US",
    providerNumberId: "pn_ersatz_von_a",
    providerAgentPhoneNumberId: registrierung,
  });
  await tauschspurEinfuegen(db, { tenantId: KUNDE, alt: ALT_ID, ersatz: ERSATZ_ID, createdAt: ANGELEGT_AM });
  const alsKunde = async (sql, werte) => {
    await db.query(MANDANT_SETZEN, [KUNDE]);
    return (await db.query(sql, werte)).rows.map((zeile) => ({ ...zeile }));
  };
  return {
    stoere: (stoerung) => stoereDatenbank(t, (text) => db.query(text), stoerung),
    starten: () => serverStarten(runner),
    nummern: () => alsKunde(NUMMERN_DES_KUNDEN, [KUNDE]),
    ersatzFallenLassen: () => alsKunde(ERSATZ_FALLEN_LASSEN, [ERSATZ_ID]),
  };
}

test("Kriterium 1: Laesst sich die Registrierung der Ersatznummer nicht in die Datenbank schreiben, geht keine Freigabe der alten Nummer an den Anbieter", GRENZE, async (t) => {
  const welt = await abgebrochenerTausch(t, { registrierung: null });
  const serverB = await welt.starten();
  const stoerung = await welt.stoere({
    tabelle: "number",
    bei: "UPDATE",
    wenn: "NEW.provider_agent_phone_number_id IS DISTINCT FROM OLD.provider_agent_phone_number_id",
  });
  const { spur, provisioner } = anbieter();

  const ergebnisse = await serverB.tausche(provisioner, registrierer());

  await stoerung.beheben();
  assert.deepEqual(ergebnisse, ["registrierung_fehlgeschlagen"]);
  assert.deepEqual(spur.freigaben, [], "die alte Nummer darf nicht freigegeben werden, solange die Ersatznummer nicht registriert in der Datenbank steht");
  assert.deepEqual(await welt.nummern(), [
    { id: ALT_ID, status: "active", registrierung: null },
    { id: ERSATZ_ID, status: "active", registrierung: null },
  ]);
});

test("Kriterium 2: Faellt die Ersatznummer aus, waehrend sie registriert wird, bleibt die alte Nummer", GRENZE, async (t) => {
  const welt = await abgebrochenerTausch(t, { registrierung: null });
  const serverB = await welt.starten();
  const { spur, provisioner } = anbieter();

  const ergebnisse = await serverB.tausche(provisioner, registrierer({ waehrendDerRegistrierung: welt.ersatzFallenLassen }));

  assert.deepEqual(ergebnisse, ["freigabe_fehlgeschlagen"]);
  assert.deepEqual(spur.freigaben, [], "der Kunde stuende sonst ohne erreichbare Nummer da");
  assert.deepEqual(await welt.nummern(), [
    { id: ALT_ID, status: "active", registrierung: null },
    { id: ERSATZ_ID, status: "failed", registrierung: `phnum_${ERSATZ_ID}` },
  ]);
});

test("Kriterium 3: Ist die Ersatznummer in der Datenbank aktiv und registriert, wird genau die alte Nummer einmal freigegeben", GRENZE, async (t) => {
  const welt = await abgebrochenerTausch(t, { registrierung: REGISTRIERUNG_VON_A });
  const serverB = await welt.starten();
  const { spur, provisioner } = anbieter();
  const sip = registrierer();

  const ergebnisse = await serverB.tausche(provisioner, sip);

  assert.deepEqual(ergebnisse, ["getauscht"]);
  assert.deepEqual(spur.freigaben, [ALT_BEIM_ANBIETER]);
  assert.deepEqual([spur.suchen, spur.bestellungen], [0, []], "eine fertige Ersatznummer wird nicht neu gekauft");
  assert.deepEqual(sip.registriert, [], "eine registrierte Ersatznummer wird nicht noch einmal registriert");
  assert.deepEqual(await welt.nummern(), [
    { id: ALT_ID, status: "released", registrierung: null },
    { id: ERSATZ_ID, status: "active", registrierung: REGISTRIERUNG_VON_A },
  ]);
});

test("Kriterium 4: Ist Server A nach dem Kauf und vor der Registrierung abgebrochen, registriert B die Ersatznummer und gibt die alte frei, ohne neu zu kaufen", GRENZE, async (t) => {
  const welt = await abgebrochenerTausch(t, { registrierung: null });
  const serverB = await welt.starten();
  const { spur, provisioner } = anbieter();
  const sip = registrierer();

  const ergebnisse = await serverB.tausche(provisioner, sip);

  assert.deepEqual(ergebnisse, ["getauscht"]);
  assert.deepEqual([spur.suchen, spur.bestellungen], [0, []], "B kauft keine zweite Ersatznummer");
  assert.deepEqual(sip.registriert, [ERSATZ_ID]);
  assert.deepEqual(spur.freigaben, [ALT_BEIM_ANBIETER]);
  assert.deepEqual(await welt.nummern(), [
    { id: ALT_ID, status: "released", registrierung: null },
    { id: ERSATZ_ID, status: "active", registrierung: `phnum_${ERSATZ_ID}` },
  ]);
});

test("Kriterium 5: Scheitert das Nachlesen der Ersatznummer nach ihrer Registrierung, bleibt die alte Nummer", GRENZE, async (t) => {
  const welt = await abgebrochenerTausch(t, { registrierung: null });
  const serverB = await welt.starten();
  const { spur, provisioner } = anbieter();
  let stoerung;
  const nachlesenStoeren = async () => {
    stoerung = await welt.stoere({ tabelle: "number", bei: "lesen", wenn: `gelesen.id = '${ERSATZ_ID}' AND ${liestNur("number")}`, hoechstens: 1 });
  };

  const ergebnisse = await serverB.tausche(provisioner, registrierer({ waehrendDerRegistrierung: nachlesenStoeren }));

  await stoerung.beheben();
  assert.deepEqual(ergebnisse, ["freigabe_fehlgeschlagen"]);
  assert.deepEqual(spur.freigaben, [], "ohne gelesenen Ersatz wird nichts freigegeben");
  assert.equal((await welt.nummern()).find(({ id }) => id === ALT_ID).status, "active");
});
