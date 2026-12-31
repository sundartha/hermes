import { test } from "node:test";
import assert from "node:assert/strict";

const { withConfigNamespaces } = await import("../config-namespaces-helper.js");
const { makePgStoreMitSperre } = await import("../pg-helpers.js");
const { stoereDatenbank } = await import("../gemeinsam/datenbank-stoerung.js");
const { nummerAendern, speicherMitNummern } = await import("../helpers/nummern-in-datenbank.js");
const { runNummerntausch } = await import("../../src/nummern/eingang.ts");

const TENANT = "t_tausch_manuell";
const ZWEITER_TENANT = "t_tausch_manuell_zwei";
const ALT = `num_${TENANT}`;
const NEU = "+12025550188";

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

const verkaufenderAnbieter = () => ({ ...anbieter(), orderNumber: async ({ e164 }) => ({ e164, providerNumberId: "pnum_neu" }) });

const registrierer = { ensureRegistration: async ({ numberId }) => ({ phoneNumberId: `phnum_${numberId}`, angelegt: true }) };

async function lauf(store, telnyx, { sipRegistrar = registrierer } = {}) {
  const eintraege = await runNummerntausch({
    store,
    config: withConfigNamespaces({ provisioningEnabled: true, maxNumbersPerTenant: 1, paymentEnabled: true }),
    numberProvisioning: () => telnyx,
    sipRegistrar,
    inboundTrunkSchreiber: null,
    logger: { log() {}, warn() {}, error() {} },
  });
  return eintraege.map(({ tenantId, ergebnis }) => ({ tenantId, ergebnis }));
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

test("Lässt sich der Ersatz für einen Kunden nicht anlegen, bleibt es bei dessen alter Nummer, und der nächste Kunde bekommt seinen Ersatz", async (t) => {
  const zweiter = { ...ALTE_NUMMER, id: `num_${ZWEITER_TENANT}`, tenantId: ZWEITER_TENANT, e164: "+4915799990089", providerNumberId: "pnum_alt_zwei" };
  const { store, db } = await speicherMitNummern({ nummern: [ALTE_NUMMER, zweiter] });
  const stoerung = await stoereDatenbank(t, (text, werte) => db.query(text, werte), {
    tabelle: "number",
    bei: "INSERT",
    wenn: `NEW.tenant_id = '${TENANT}'`,
  });

  const ergebnisse = await lauf(store, verkaufenderAnbieter());
  await stoerung.beheben();

  assert.deepEqual(ergebnisse, [
    { tenantId: TENANT, ergebnis: "kauf_fehlgeschlagen" },
    { tenantId: ZWEITER_TENANT, ergebnis: "ersatz_aktiv" },
  ]);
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
  await store.init();
  ausgefallen.ja = true;
  store.load = () => {
    throw kaputt();
  };
  return store;
}

test("Bricht der Gesamtlauf ab, scheitert er mit dem Grund, statt still zu enden", async () => {
  const { runner } = await nachErstemFehlschlag();
  const store = await speicherFaelltAus(runner);

  await assert.rejects(lauf(store, anbieter(), { sipRegistrar: null }), { message: "Speicher kaputt" });
});

test("Fehlt der Registrierer, ist der Ersatz gekauft, aber der Tausch meldet die Registrierung als offen", async () => {
  const { store, ersatzSetzen } = await nachErstemFehlschlag();
  await ersatzSetzen("provisioning");

  assert.deepEqual(await lauf(store, verkaufenderAnbieter(), { sipRegistrar: null }), [{ tenantId: TENANT, ergebnis: "registrierung_fehlgeschlagen" }]);
});
