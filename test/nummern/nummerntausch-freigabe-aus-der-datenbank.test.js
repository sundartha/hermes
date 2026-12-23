import assert from "node:assert/strict";
import { test } from "node:test";

import { runNummerntausch } from "../../src/nummern/eingang.ts";
import { zustandsFunktionen } from "../../src/store.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { nummerEinfuegen, tauschspurEinfuegen } from "../helpers/nummern-in-datenbank.js";
import { makePgStoreMitSperre, makePgTestStore } from "../pg-helpers.js";

const GRENZE = { timeout: 20_000 };
const KUNDE = "t_tausch_freigabe";
const ALT_ID = "num_tausch_freigabe_alt";
const ERSATZ_ID = "num_tausch_freigabe_ersatz";
const ALT_E164 = "+4915799990088";
const ERSATZ_E164 = "+12025550188";
const ALT_BEIM_ANBIETER = "pn_tausch_freigabe_alt";
const REGISTRIERUNG_VON_A = "phnum_von_server_a";
const ANGELEGT_AM = "2026-12-01T10:00:00.000Z";
const KANDIDATEN_GEFUNDEN = "[kundennummern]";

const MANDANT_SETZEN = "SELECT set_config('app.current_tenant', $1, false)";
const KUNDE_ANLEGEN = "INSERT INTO tenant (id, status) VALUES ($1, 'active')";
const NUMMERN_DES_KUNDEN = "SELECT id, status, provider_agent_phone_number_id AS registrierung FROM number WHERE tenant_id = $1 ORDER BY id";
const ERSATZ_FALLEN_LASSEN = "UPDATE number SET status = 'failed' WHERE id = $1";
const NUMMERN_LESEN = /^\s*SELECT[\s\S]*\bFROM\s+(number|nummern_aller_mandanten)\b/i;
const REGISTRIERUNG_SCHREIBEN = /^\s*(UPDATE|INSERT)[\s\S]*\bprovider_agent_phone_number_id\b/i;

const konfiguration = () =>
  withConfigNamespaces({ provisioningEnabled: true, maxNumbers: 50, maxNumbersPerTenant: 1, paymentEnabled: true });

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

function registrierer() {
  const registriert = [];
  return {
    registriert,
    async ensureRegistration({ numberId }) {
      registriert.push(numberId);
      return { phoneNumberId: `phnum_${numberId}`, angelegt: true };
    },
    async removeRegistration() {},
  };
}

function gestoerterLaeufer(runner) {
  const stoerung = { kandidatenGefunden: false, nachAnfordern: null, nummernLesen: false, registrierungSchreiben: false };
  const pruefe = (text) => {
    if (stoerung.nummernLesen && NUMMERN_LESEN.test(text)) throw new Error("Datenbank antwortet nicht");
    if (stoerung.registrierungSchreiben && REGISTRIERUNG_SCHREIBEN.test(text)) throw new Error("Testaufbau: Registrierung nicht schreibbar");
  };
  const laeufer = {
    withClient: (arbeit) =>
      runner.withClient((client) =>
        arbeit({
          ...client,
          query: async (text, werte) => {
            pruefe(text);
            const antwort = await client.query(text, werte);
            if (text.trim() === "COMMIT" && stoerung.kandidatenGefunden && stoerung.nachAnfordern) {
              const eingriff = stoerung.nachAnfordern;
              stoerung.nachAnfordern = null;
              await eingriff();
            }
            return antwort;
          },
        }),
      ),
  };
  return { laeufer, stoerung };
}

async function serverStarten(runner) {
  const { laeufer, stoerung } = gestoerterLaeufer(runner);
  const store = makePgStoreMitSperre(laeufer);
  Object.assign(store, zustandsFunktionen(store));
  await store.init();
  const zeilen = [];
  const logger = {
    log: (zeile) => {
      if (zeile.startsWith(KANDIDATEN_GEFUNDEN)) stoerung.kandidatenGefunden = true;
      zeilen.push(zeile);
    },
    warn: () => {},
    error: (zeile) => zeilen.push(zeile),
  };
  return {
    store,
    stoerung,
    tausche: async (provisioner, sipRegistrar) => {
      await runNummerntausch({
        store,
        config: konfiguration(),
        numberProvisioning: () => provisioner,
        sipRegistrar,
        inboundTrunkSchreiber: null,
        audit: { record: async () => {} },
        logger,
      });
      return zeilen.filter((zeile) => zeile.startsWith("[nummerntausch] tenant=")).map((zeile) => zeile.split("ergebnis=")[1]);
    },
  };
}

async function abgebrochenerTausch(t, { registrierung }) {
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
  const { db, runner } = await makePgTestStore();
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
    starten: () => serverStarten(runner),
    nummern: () => alsKunde(NUMMERN_DES_KUNDEN, [KUNDE]),
    ersatzFallenLassen: () => alsKunde(ERSATZ_FALLEN_LASSEN, [ERSATZ_ID]),
  };
}

function ersatzInDerKopie({ store }) {
  const { numbers } = store.load();
  return numbers.find(({ id }) => id === ERSATZ_ID);
}

test("Kriterium 1: Laesst sich die Registrierung der Ersatznummer nicht in die Datenbank schreiben, geht keine Freigabe der alten Nummer an den Anbieter", GRENZE, async (t) => {
  const welt = await abgebrochenerTausch(t, { registrierung: null });
  const serverB = await welt.starten();
  serverB.stoerung.registrierungSchreiben = true;
  const { spur, provisioner } = anbieter();

  const ergebnisse = await serverB.tausche(provisioner, registrierer());

  serverB.stoerung.registrierungSchreiben = false;
  assert.deepEqual(ergebnisse, ["registrierung_fehlgeschlagen"]);
  assert.deepEqual(spur.freigaben, [], "die alte Nummer darf nicht freigegeben werden, solange die Ersatznummer nicht registriert in der Datenbank steht");
  assert.deepEqual(await welt.nummern(), [
    { id: ALT_ID, status: "active", registrierung: null },
    { id: ERSATZ_ID, status: "active", registrierung: null },
  ]);
});

test("Kriterium 2: Ist die Ersatznummer in der Datenbank nicht mehr aktiv, die Kopie des Servers fuehrt sie aber so, bleibt die alte Nummer", GRENZE, async (t) => {
  const welt = await abgebrochenerTausch(t, { registrierung: REGISTRIERUNG_VON_A });
  const serverB = await welt.starten();
  serverB.stoerung.nachAnfordern = () => welt.ersatzFallenLassen();
  const { spur, provisioner } = anbieter();

  const ergebnisse = await serverB.tausche(provisioner, registrierer());

  assert.equal(serverB.stoerung.nachAnfordern, null, "Aufbau: die Ersatznummer wurde nach dem Anfordern in der Datenbank fallen gelassen");
  assert.equal(ersatzInDerKopie(serverB)?.status, "active", "Aufbau: die Kopie von B fuehrt die Ersatznummer als aktiv");
  assert.deepEqual(ergebnisse, ["freigabe_fehlgeschlagen"]);
  assert.deepEqual(spur.freigaben, [], "der Kunde stuende sonst ohne erreichbare Nummer da");
  assert.deepEqual(await welt.nummern(), [
    { id: ALT_ID, status: "active", registrierung: null },
    { id: ERSATZ_ID, status: "failed", registrierung: REGISTRIERUNG_VON_A },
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

test("Kriterium 5: Scheitert das Nachlesen der Ersatznummer, bleibt die alte Nummer", GRENZE, async (t) => {
  const welt = await abgebrochenerTausch(t, { registrierung: REGISTRIERUNG_VON_A });
  const serverB = await welt.starten();
  serverB.stoerung.nachAnfordern = async () => {
    serverB.stoerung.nummernLesen = true;
  };
  const { spur, provisioner } = anbieter();

  const ergebnisse = await serverB.tausche(provisioner, registrierer());

  serverB.stoerung.nummernLesen = false;
  assert.deepEqual(ergebnisse, ["freigabe_fehlgeschlagen"]);
  assert.deepEqual(spur.freigaben, []);
  assert.equal((await welt.nummern()).find(({ id }) => id === ALT_ID).status, "active");
});
