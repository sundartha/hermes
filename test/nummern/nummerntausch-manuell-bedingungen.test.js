import { test } from "node:test";
import assert from "node:assert/strict";

const { withConfigNamespaces } = await import("../config-namespaces-helper.js");
const { makePgStoreMitSperre } = await import("../pg-helpers.js");
const { nummerAendern, speicherMitNummern } = await import("../helpers/nummern-in-datenbank.js");
const { zustandsFunktionen } = await import("../../src/store.js");
const { runNummerntausch } = await import("../../src/nummern/eingang.ts");

const TENANT = "t_tausch_manuell";
const ALT = `num_${TENANT}`;
const NEU = "+12025550188";
const LOGZEILE = /ergebnis=(\S+)$/;

function anbieter() {
  const spur = { bestellungen: 0 };
  return {
    spur,
    async searchNumbers() {
      return [{ e164: NEU }];
    },
    async bestellungenZurReferenz() {
      return [];
    },
    async orderNumber() {
      spur.bestellungen += 1;
      throw new Error("Telnyx lehnt ab");
    },
    async releaseNumber() {},
  };
}

async function lauf(store, telnyx) {
  const zeilen = [];
  const logger = { log: (zeile) => zeilen.push(zeile), warn() {}, error() {} };
  await runNummerntausch({
    store,
    config: withConfigNamespaces({ provisioningEnabled: true, maxNumbers: 50, maxNumbersPerTenant: 1, paymentEnabled: true }),
    numberProvisioning: () => telnyx,
    sipRegistrar: { ensureRegistration: async ({ numberId }) => ({ phoneNumberId: `phnum_${numberId}`, angelegt: true }) },
    inboundTrunkSchreiber: null,
    logger,
  });
  return zeilen.filter((zeile) => zeile.startsWith("[nummerntausch]")).map((zeile) => zeile.match(LOGZEILE)[1]);
}

const ALTE_NUMMER = {
  id: ALT,
  tenantId: TENANT,
  e164: "+4915799990088",
  provider: "telnyx",
  status: "active",
  providerNumberId: "pnum_alt",
  country: "DE",
};
const ERSATZ_LESEN = "SELECT id, status FROM number WHERE tenant_id = $1 AND id <> $2";

async function mitAlterNummer() {
  const { store, db, runner } = await speicherMitNummern({ nummern: [ALTE_NUMMER] });
  async function ersatz() {
    await db.query("SELECT set_config('app.current_tenant', $1, false)", [TENANT]);
    const [zeile] = (await db.query(ERSATZ_LESEN, [TENANT, ALT])).rows;
    return zeile ? { ...zeile } : null;
  }
  async function ersatzSetzen(status) {
    await nummerAendern(db, { id: (await ersatz()).id, tenantId: TENANT, status });
    await store.init();
  }
  return { store, runner, ersatz, ersatzSetzen };
}

async function nachErstemFehlschlag() {
  const bestand = await mitAlterNummer();
  const telnyx = anbieter();
  await lauf(bestand.store, telnyx);
  return { ...bestand, telnyx };
}

test("Ersatznummer ist in der Datenbank released -> manuell, kein neuer Kauf, bleibt released", async () => {
  const { store, telnyx, ersatz, ersatzSetzen } = await nachErstemFehlschlag();
  await ersatzSetzen("released");

  const ergebnisse = await lauf(store, telnyx);

  assert.deepEqual(ergebnisse, ["manuell"]);
  assert.equal(telnyx.spur.bestellungen, 1);
  assert.equal((await ersatz()).status, "released");
});

test("Ersatznummer provisioning und nicht released -> wird erneut gekauft", async () => {
  const { store, telnyx } = await nachErstemFehlschlag();

  await lauf(store, telnyx);

  assert.equal(telnyx.spur.bestellungen, 2);
});

const { starteNummerntausch } = await import("../../src/nummern/eingang.ts");

function konfiguration() {
  return withConfigNamespaces({ provisioningEnabled: true, maxNumbers: 50, maxNumbersPerTenant: 1, paymentEnabled: true });
}

async function protokollierterLauf({ store, telnyx, sipRegistrar, config = konfiguration() }) {
  const log = [];
  const fehler = [];
  await runNummerntausch({
    store,
    config,
    numberProvisioning: () => telnyx,
    sipRegistrar,
    inboundTrunkSchreiber: null,
    logger: { log: (zeile) => log.push(zeile), warn() {}, error: (zeile) => fehler.push(zeile) },
  });
  return { log, fehler };
}

test("Scheitert der Kauf, steht der Grund des Anbieters im Fehlerprotokoll und die Kandidatenzahl im Bestandsprotokoll", async () => {
  const { store } = await mitAlterNummer();

  const { log, fehler } = await protokollierterLauf({ store, telnyx: anbieter() });

  assert.ok(log.includes("[kundennummern] aktive_ausserhalb_plus1=1"));
  assert.equal(fehler.length, 1);
  assert.match(fehler[0], /^\[nummerntausch\] Kauf fehlgeschlagen number=\S+: Telnyx lehnt ab$/);
});

test("Scheitert die Registrierung der Ersatznummer, steht der Grund im Fehlerprotokoll", async () => {
  const { store, telnyx, ersatzSetzen } = await nachErstemFehlschlag();
  await ersatzSetzen("provisioning");
  const bestellt = { e164: NEU, providerNumberId: "pnum_neu" };
  telnyx.orderNumber = async () => bestellt;
  const sipRegistrar = {
    ensureRegistration: async () => {
      throw new Error("Registrierer abgelehnt");
    },
  };

  const { fehler } = await protokollierterLauf({ store, telnyx, sipRegistrar });

  assert.ok(fehler.some((zeile) => /Registrierung fehlgeschlagen number=\S+: Registrierer abgelehnt$/.test(zeile)));
});

test("Bricht der Tausch einer Nummer ab, steht der Grund mit der Mandanten-Kennung im Fehlerprotokoll", async () => {
  const { store } = await nachErstemFehlschlag();
  const config = {
    ...konfiguration(),
    provisioning: {
      get provisioningEnabled() {
        throw new Error("Sperre kaputt");
      },
    },
  };

  const { fehler } = await protokollierterLauf({ store, telnyx: anbieter(), config, sipRegistrar: null });

  assert.deepEqual(fehler, [`[nummerntausch] Fehler tenant=${TENANT}: Sperre kaputt`]);
});

async function speicherFaelltAus(runner) {
  const ausgefallen = { ja: false };
  const kaputt = () => new Error("Speicher kaputt");
  const store = makePgStoreMitSperre({
    withClient: (arbeit) =>
      runner.withClient((client) =>
        arbeit({ ...client, query: (text, werte) => (ausgefallen.ja ? Promise.reject(kaputt()) : client.query(text, werte)) }),
      ),
  });
  Object.assign(store, zustandsFunktionen(store));
  await store.init();
  ausgefallen.ja = true;
  store.load = () => {
    throw kaputt();
  };
  return store;
}

test("Bricht der Gesamtlauf ab, steht der Grund im Fehlerprotokoll", async () => {
  const { runner } = await nachErstemFehlschlag();
  const store = await speicherFaelltAus(runner);
  const fehler = [];

  await starteNummerntausch({
    store,
    config: withConfigNamespaces({ provisioningEnabled: true, maxNumbers: 50, maxNumbersPerTenant: 1 }),
    numberProvisioning: () => anbieter(),
    sipRegistrar: null,
    inboundTrunkSchreiber: null,
    logger: { log() {}, warn() {}, error: (zeile) => fehler.push(zeile) },
  });

  assert.deepEqual(fehler, ["[nummerntausch] Lauf abgebrochen: Speicher kaputt"]);
});

test("Fehlt der Registrierer, bleibt die Registrierung der Ersatznummer ohne Fehlerprotokoll offen", async () => {
  const { store, telnyx, ersatzSetzen } = await nachErstemFehlschlag();
  await ersatzSetzen("provisioning");
  telnyx.orderNumber = async () => ({ e164: NEU, providerNumberId: "pnum_neu" });

  const { log, fehler } = await protokollierterLauf({ store, telnyx, sipRegistrar: null });

  assert.deepEqual(fehler, []);
  assert.ok(log.some((zeile) => /^\[nummerntausch\] .*ergebnis=registrierung_fehlgeschlagen$/.test(zeile)));
});
