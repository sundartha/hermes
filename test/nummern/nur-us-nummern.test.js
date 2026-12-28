import { test } from "node:test";
import assert from "node:assert/strict";
import { nummernIn, speicherMitNummern } from "../pg-helpers.js";
import { nummerZumKaufen } from "./kauf-hilfen.js";
import { createQueue, makeProvisioningOrchestrator, handleProvisionJob } from "../../src/nummern/eingang.ts";
import { numberProvisioning } from "../../src/telephony/registry.ts";
import { config } from "../../src/config.ts";
import { withFetch } from "../helpers.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

const ZAHLUNGSART_KARTE = "card";
const PLATTFORMLAND = "DE";
const KAUFLAND = "US";
const NUMMER = { IN_EINRICHTUNG: "provisioning", AKTIV: "active" };
const NUMMER_FEHLGESCHLAGEN = "failed";
const TENANT = "t_nur_us";
const NUMMER_ID = "num_nur_us";
const AUFTRAGSART = "provision_number";
const ANGEFRAGTE_LAENDER = ["DE", "FR", "XX", "", undefined];
const KANADA = "CA";
const KANADISCHE_NUMMER = "+14165550123";

function attrappe(angebot = "+12025550100") {
  const suchen = [];
  const bestellungen = [];
  const bestellargumente = [];
  return {
    suchen,
    bestellungen,
    bestellargumente,
    async searchNumbers({ countryCode }) {
      suchen.push(countryCode);
      return [{ e164: angebot }];
    },
    async bestellungenZurReferenz() {
      return [];
    },
    async orderNumber(argumente) {
      const { e164 } = argumente;
      bestellungen.push(e164);
      bestellargumente.push(argumente);
      return { e164, providerNumberId: "num_ext_1" };
    },
  };
}

function attrappeJeLand(angebote) {
  const anbieter = attrappe();
  anbieter.searchNumbers = async ({ countryCode }) => {
    anbieter.suchen.push(countryCode);
    return (angebote[countryCode] ?? []).map((e164) => ({ e164 }));
  };
  return anbieter;
}

const landDerNummer = async (db) =>
  (await db.query("SELECT id, status, e164, country FROM number ORDER BY id")).rows.map((zeile) => ({ ...zeile }));

const findNumber = (state, id) => state.numbers.find((nummer) => nummer.id === id) ?? null;

function orchestratorFuer(store, queue, anbieter) {
  return makeProvisioningOrchestrator({
    store,
    config: withConfigNamespaces({ paymentEnabled: false }),
    queue,
    billing: abrechnungsAttrappe(),
    metering: { recordNumberMonthMeter() {}, recordDueNumberMonthMeters: () => ({}) },
    numberProvisioning: () => anbieter,
    handleProvisionJob,
    resolveProvisionRetry: () => ({ ok: false }),
    audit: () => {},
    classifyQueuedProvisioningJobs: () => ({ close: [], hold: [], redrive: [] }),
    findNumber,
  });
}

for (const land of ANGEFRAGTE_LAENDER) {
  test(`Hintergrundkauf sucht fuer Nummer mit Land ${land ?? "(leer)"} bei Plattformland DE nur in US`, async () => {
    const vorher = config.provisioning.provisioningCountry;
    config.provisioning.provisioningCountry = PLATTFORMLAND;
    try {
      const { store, db } = await speicherMitNummern({ numbers: [{ id: NUMMER_ID, tenantId: TENANT, status: NUMMER.IN_EINRICHTUNG, country: land }] });
      store.setTenantStripe(TENANT, { customerId: "cus_nur_us", paymentMethodId: "pm_nur_us", paymentMethodType: ZAHLUNGSART_KARTE });
      const queue = createQueue();
      queue.enqueue({
        kind: AUFTRAGSART,
        payload: { numberId: NUMMER_ID },
        idempotencyKey: `provision_${NUMMER_ID}`,
      });
      const anbieter = attrappe();

      await orchestratorFuer(store, queue, anbieter).runProvisioningDrainExclusive();

      assert.deepEqual(anbieter.suchen, [KAUFLAND], "genau eine Suche, nur im Kaufland");
      assert.deepEqual(anbieter.bestellungen, ["+12025550100"]);
      assert.equal(anbieter.bestellargumente[0].freigabe, undefined, "fuer US nennt die Laenderliste keine Freigabe-Kennung");
      await store.schreibvorgaengeAbwarten();
      const [nummer] = await nummernIn(db);
      assert.equal(nummer.status, NUMMER.AKTIV);
      assert.deepEqual(
        (await landDerNummer(db)).map((zeile) => zeile.country),
        [KAUFLAND],
        "die Nummer traegt das Land, in dem gekauft wurde",
      );
    } finally {
      config.provisioning.provisioningCountry = vorher;
    }
  });
}

test("Hintergrundkauf fuer Nummer mit Land CA bei Plattformland DE: sucht in CA und kauft die kanadische Nummer", async () => {
  const vorher = config.provisioning.provisioningCountry;
  config.provisioning.provisioningCountry = PLATTFORMLAND;
  try {
    const { store, db } = await speicherMitNummern({ numbers: [{ id: NUMMER_ID, tenantId: TENANT, status: NUMMER.IN_EINRICHTUNG, country: KANADA }] });
    store.setTenantStripe(TENANT, { customerId: "cus_nur_us", paymentMethodId: "pm_nur_us", paymentMethodType: ZAHLUNGSART_KARTE });
    const queue = createQueue();
    queue.enqueue({ kind: AUFTRAGSART, payload: { numberId: NUMMER_ID }, idempotencyKey: `provision_${NUMMER_ID}` });
    const anbieter = attrappe(KANADISCHE_NUMMER);

    await orchestratorFuer(store, queue, anbieter).runProvisioningDrainExclusive();

    assert.deepEqual(anbieter.suchen, [KANADA], "genau eine Suche, in Kanada");
    assert.deepEqual(anbieter.bestellungen, [KANADISCHE_NUMMER]);
    assert.equal(anbieter.bestellargumente[0].freigabe, undefined, "fuer CA nennt die Laenderliste keine Freigabe-Kennung");
    await store.schreibvorgaengeAbwarten();
    const [nummer] = await nummernIn(db);
    assert.equal(nummer.status, NUMMER.AKTIV);
    assert.deepEqual(
      (await landDerNummer(db)).map((zeile) => zeile.country),
      [KANADA],
      "mit Treffer in Kanada bleibt die Nummer kanadisch",
    );
  } finally {
    config.provisioning.provisioningCountry = vorher;
  }
});

const US_ANGEBOT = "+12025550100";

test("Hintergrundkauf fuer Nummer mit Land CA ohne kanadisches Angebot: weicht einmal auf US aus, der Kunde hat genau eine aktive US-Nummer", async () => {
  const vorher = config.provisioning.provisioningCountry;
  config.provisioning.provisioningCountry = PLATTFORMLAND;
  try {
    const { store, db } = await speicherMitNummern({ numbers: [{ id: NUMMER_ID, tenantId: TENANT, status: NUMMER.IN_EINRICHTUNG, country: KANADA }] });
    store.setTenantStripe(TENANT, { customerId: "cus_nur_us", paymentMethodId: "pm_nur_us", paymentMethodType: ZAHLUNGSART_KARTE });
    const queue = createQueue();
    queue.enqueue({ kind: AUFTRAGSART, payload: { numberId: NUMMER_ID }, idempotencyKey: `provision_${NUMMER_ID}` });
    const anbieter = attrappeJeLand({ [KANADA]: [], [KAUFLAND]: [US_ANGEBOT] });

    await orchestratorFuer(store, queue, anbieter).runProvisioningDrainExclusive();

    assert.deepEqual(anbieter.suchen, [KANADA, KAUFLAND], "erst Kanada, dann genau einmal US");
    assert.deepEqual(anbieter.bestellungen, [US_ANGEBOT], "genau eine Bestellung, die US-Nummer");
    assert.equal(anbieter.bestellargumente[0].freigabe, undefined, "beim Ausweichen gilt die Kennung der US-Zeile, nicht die des Kundenlands");
    await store.schreibvorgaengeAbwarten();
    assert.deepEqual(await landDerNummer(db), [{ id: NUMMER_ID, status: NUMMER.AKTIV, e164: US_ANGEBOT, country: KAUFLAND }]);
  } finally {
    config.provisioning.provisioningCountry = vorher;
  }
});

const GROSSBRITANNIEN = "GB";
const BRITISCHE_NUMMER = "+443301234567";
const BRITISCHE_FREIGABE = "941bda4d-2d99-40f4-8ccf-dc91aba0eb19";

test("Ein Kunde aus Grossbritannien bekommt die angebotene britische Nummer, bestellt mit der Freigabe-Kennung fuer Grossbritannien", async () => {
  const { store, db } = await speicherMitNummern({
    numbers: [{ id: NUMMER_ID, tenantId: TENANT, status: NUMMER.IN_EINRICHTUNG, country: GROSSBRITANNIEN }],
  });
  store.setTenantStripe(TENANT, { customerId: "cus_nur_us", paymentMethodId: "pm_nur_us", paymentMethodType: ZAHLUNGSART_KARTE });
  const queue = createQueue();
  queue.enqueue({ kind: AUFTRAGSART, payload: { numberId: NUMMER_ID }, idempotencyKey: `provision_${NUMMER_ID}` });
  const anbieter = attrappeJeLand({ [GROSSBRITANNIEN]: [BRITISCHE_NUMMER], [KAUFLAND]: [US_ANGEBOT] });

  await orchestratorFuer(store, queue, anbieter).runProvisioningDrainExclusive();

  assert.deepEqual(anbieter.suchen, [GROSSBRITANNIEN], "genau eine Suche, in Grossbritannien");
  assert.deepEqual(anbieter.bestellungen, [BRITISCHE_NUMMER], "genau eine Bestellung, die britische Nummer");
  assert.equal(anbieter.bestellargumente[0].freigabe, BRITISCHE_FREIGABE, "ohne die Kennung lehnt Telnyx die Bestellung ab");
  await store.schreibvorgaengeAbwarten();
  assert.deepEqual(await landDerNummer(db), [
    { id: NUMMER_ID, status: NUMMER.AKTIV, e164: BRITISCHE_NUMMER, country: GROSSBRITANNIEN },
  ]);
});

test("Gibt es keine britische Nummer, bekommt der Kunde aus Grossbritannien eine US-Nummer, bestellt ohne die britische Freigabe-Kennung", async () => {
  const { store, db } = await speicherMitNummern({
    numbers: [{ id: NUMMER_ID, tenantId: TENANT, status: NUMMER.IN_EINRICHTUNG, country: GROSSBRITANNIEN }],
  });
  store.setTenantStripe(TENANT, { customerId: "cus_nur_us", paymentMethodId: "pm_nur_us", paymentMethodType: ZAHLUNGSART_KARTE });
  const queue = createQueue();
  queue.enqueue({ kind: AUFTRAGSART, payload: { numberId: NUMMER_ID }, idempotencyKey: `provision_${NUMMER_ID}` });
  const anbieter = attrappeJeLand({ [GROSSBRITANNIEN]: [], [KAUFLAND]: [US_ANGEBOT] });

  await orchestratorFuer(store, queue, anbieter).runProvisioningDrainExclusive();

  assert.deepEqual(anbieter.suchen, [GROSSBRITANNIEN, KAUFLAND], "erst Grossbritannien, dann genau einmal US");
  assert.deepEqual(anbieter.bestellungen, [US_ANGEBOT], "genau eine Bestellung, die US-Nummer");
  assert.equal(anbieter.bestellargumente[0].freigabe, undefined, "die britische Kennung gilt nicht fuer eine US-Nummer");
  await store.schreibvorgaengeAbwarten();
  assert.deepEqual(await landDerNummer(db), [{ id: NUMMER_ID, status: NUMMER.AKTIV, e164: US_ANGEBOT, country: KAUFLAND }]);
});

test("Kauf fuer Nummer mit Land CA, weder Kanada noch US bieten eine Nummer: Nummer failed, keine Bestellung, Meldung nennt US", async () => {
  const { kaufen, nummer } = await nummerZumKaufen({ numberId: NUMMER_ID, tenantId: TENANT, country: KANADA });
  const anbieter = attrappeJeLand({});

  await assert.rejects(
    kaufen({ provisioner: anbieter, billing: abrechnungsAttrappe(), opts: { countryCode: KANADA, type: "local" } }),
    { message: "provisionNumber: keine kaufbare Nummer fuer US verfuegbar" },
  );

  assert.deepEqual(anbieter.suchen, [KANADA, KAUFLAND], "nach Kanada genau ein Versuch in US");
  assert.deepEqual(anbieter.bestellungen, []);
  assert.equal((await nummer()).status, NUMMER_FEHLGESCHLAGEN);
});

test("Kauf fuer Nummer mit Land US ohne Angebot: keine zweite Suche, Nummer failed", async () => {
  const { kaufen, nummer } = await nummerZumKaufen({ numberId: NUMMER_ID, tenantId: TENANT, country: KAUFLAND });
  const anbieter = attrappeJeLand({});

  await assert.rejects(
    kaufen({ provisioner: anbieter, billing: abrechnungsAttrappe(), opts: { countryCode: KAUFLAND, type: "local" } }),
    { message: "provisionNumber: keine kaufbare Nummer fuer US verfuegbar" },
  );

  assert.deepEqual(anbieter.suchen, [KAUFLAND], "US ist schon das Ausweichland, es wird nicht noch einmal gesucht");
  assert.deepEqual(anbieter.bestellungen, []);
  assert.equal((await nummer()).status, NUMMER_FEHLGESCHLAGEN);
});

test("Ausweichen auf US mit zunaechst offener Bestellung: der spaetere Lauf schliesst sie ab, die Nummer traegt country US", async () => {
  const { kaufen, db } = await nummerZumKaufen({ numberId: NUMMER_ID, tenantId: TENANT, country: KANADA });
  const opts = { countryCode: KANADA, type: "local" };
  const anbieter = attrappeJeLand({ [KANADA]: [], [KAUFLAND]: [US_ANGEBOT] });
  anbieter.orderNumber = async (argumente) => {
    anbieter.bestellungen.push(argumente.e164);
    throw Object.assign(new Error("Bestellung noch offen"), { bestellungOffen: true });
  };

  await assert.rejects(kaufen({ provisioner: anbieter, billing: abrechnungsAttrappe(), opts }), /noch offen/);
  assert.deepEqual(anbieter.bestellungen, [US_ANGEBOT]);

  await db.query("SELECT set_config('app.current_tenant', $1, false)", [TENANT]);
  await db.query("UPDATE number SET kauf_anspruch_bis = now() - interval '1 second'");
  anbieter.bestellungenZurReferenz = async () => [{ status: "success", e164: US_ANGEBOT, providerNumberId: "num_ext_1" }];
  await kaufen({ provisioner: anbieter, billing: abrechnungsAttrappe(), opts });

  assert.deepEqual(anbieter.bestellungen, [US_ANGEBOT], "der spaetere Lauf bestellt nicht noch einmal");
  assert.deepEqual(await landDerNummer(db), [{ id: NUMMER_ID, status: NUMMER.AKTIV, e164: US_ANGEBOT, country: KAUFLAND }]);
});

const NICHT_KAUFBAR = { land: "DE", nummer: "+4915799990001" };
const SPERR_TENANT = "t_sperre";
const KAUF_ARGUMENTE = { connectionId: "conn_sperre", holdAmountCents: 500, currency: "eur" };

async function ohneHttp(run) {
  const anfragen = [];
  const vorher = { ...config.telephony };
  config.telephony.telnyxApiKey = "KEYtest-nur-us-sperre";
  config.telephony.telnyxApiBase = "https://telnyx.test";
  try {
    await withFetch((url) => {
      anfragen.push(String(url));
      return Promise.reject(new Error("unerwartete HTTP-Anfrage an Telnyx"));
    }, run);
  } finally {
    Object.assign(config.telephony, vorher);
  }
  return anfragen;
}

async function zahlenderMandantMitNummer() {
  const umgebung = await nummerZumKaufen({ numberId: NUMMER_ID, tenantId: SPERR_TENANT, country: KAUFLAND });
  await umgebung.store.setTenantStripe(SPERR_TENANT, { customerId: "cus_sperre", paymentMethodId: "pm_sperre", paymentMethodType: ZAHLUNGSART_KARTE });
  return umgebung;
}

function abrechnungsAttrappe() {
  const holds = [];
  return {
    holds,
    async placeHold(auftrag) {
      holds.push(auftrag);
      return { paymentIntentId: "pi_sperre" };
    },
    async cancelHold() {},
    async captureHold() {},
  };
}

test("Nummernkauf direkt mit Land DE: searchNumbers scheitert mit dem Land und ohne HTTP-Anfrage", async () => {
  const anfragen = await ohneHttp(() =>
    assert.rejects(numberProvisioning().searchNumbers({ countryCode: NICHT_KAUFBAR.land }), /DE/),
  );
  assert.deepEqual(anfragen, []);
});

test("Nummernkauf direkt mit +49-Nummer: orderNumber scheitert mit dem Land und ohne HTTP-Anfrage", async () => {
  const anfragen = await ohneHttp(() =>
    assert.rejects(numberProvisioning().orderNumber({ e164: NICHT_KAUFBAR.nummer }), /DE/),
  );
  assert.deepEqual(anfragen, []);
});

test("Kaufauftrag ueber den Worker mit countryCode DE: Meldung nennt das Land, kein Hold, keine Suche, Nummer failed", async () => {
  const { kaufen, nummer } = await zahlenderMandantMitNummer();
  const anbieter = attrappe();
  const abrechnung = abrechnungsAttrappe();

  await assert.rejects(
    kaufen({ provisioner: anbieter, billing: abrechnung, opts: { ...KAUF_ARGUMENTE, countryCode: NICHT_KAUFBAR.land } }),
    /DE/,
  );

  assert.equal(abrechnung.holds.length, 0, "placeHold 0-mal");
  assert.deepEqual(anbieter.suchen, []);
  assert.deepEqual(anbieter.bestellungen, []);
  assert.equal((await nummer()).status, NUMMER_FEHLGESCHLAGEN);
});

test("US-Suche liefert +49-Treffer: nichts wird bestellt, kein Hold, Nummer failed", async () => {
  const { kaufen, nummer } = await zahlenderMandantMitNummer();
  const anbieter = attrappe();
  anbieter.searchNumbers = async ({ countryCode }) => {
    anbieter.suchen.push(countryCode);
    return [{ e164: NICHT_KAUFBAR.nummer }];
  };
  const abrechnung = abrechnungsAttrappe();

  await assert.rejects(
    kaufen({ provisioner: anbieter, billing: abrechnung, opts: { ...KAUF_ARGUMENTE, countryCode: KAUFLAND } }),
    /DE/,
  );

  assert.deepEqual(anbieter.suchen, [KAUFLAND]);
  assert.deepEqual(anbieter.bestellungen, []);
  assert.equal(abrechnung.holds.length, 0, "placeHold 0-mal");
  assert.equal((await nummer()).status, NUMMER_FEHLGESCHLAGEN);
});
