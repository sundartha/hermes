import assert from "node:assert/strict";
import { test } from "node:test";

import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { NUMBER_SWAP_JOB } from "../../src/begriffe/nummern-vergabe.ts";
import { liesRestminuten, makeMetering } from "../../src/billing/eingang.ts";
import { makeMemoryQueue, makeProvisioningOrchestrator } from "../../src/nummern/eingang.ts";
import { zustandsFunktionen } from "../../src/store.js";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { KONTINGENT_JE_TARIF } from "../helpers/freie-minuten.js";
import { makePgStoreMitSperre, makePgTestStore, pflichtSchreibwegeVon } from "../pg-helpers.js";

const ZEITGRENZE_MS = 20_000;
const GRENZE = { timeout: ZEITGRENZE_MS };
const MONAT = "2027-03";
const JETZT = "2027-03-10T08:15:00.000Z";
const JETZT_MS = Date.parse(JETZT);
const VORMONAT = "2027-02-15T08:15:00.000Z";
const PERIODENBEGINN_SEKUNDEN = Date.parse("2027-03-01T00:00:00.000Z") / 1000;
const MIETE_CENT = 92;
const KONTINGENT = KONTINGENT_JE_TARIF.starter;
const KUNDE_X = "t_nummernmiete_x";
const KUNDE_Y = "t_nummernmiete_y";
const LESEFEHLER = "gebuchte nummernmonate gestoert";
const BUCHUNG_FEHLGESCHLAGEN = "[number-month] Buchung fehlgeschlagen:";

const MANDANT_SETZEN = "SELECT set_config('app.current_tenant', $1, false)";
const KUNDE_ANLEGEN = `INSERT INTO tenant (id, status, stripe_plan_slug, stripe_current_period_start, abo_zustand)
  VALUES ($1, 'active', 'starter', $2, 'aktiv')`;
const MIETEN_SQL = "SELECT id FROM usage_event WHERE tenant_id = $1 AND kind = 'number_month' ORDER BY id";
const EREIGNIS_ANLEGEN = `INSERT INTO usage_event (id, tenant_id, call_id, number_id, kind, quantity, cost_cents, occurred_at)
  VALUES ($1, $2, NULL, $3, $4, $5, 0, $6)`;

const MANDANT_GESETZT = /app\.current_tenant/;
const VORLAUF = /^\s*(BEGIN\b|SELECT set_config\()/i;
const LESEN_AUS_NUTZUNGSEREIGNISSEN = /\bFROM\s+usage_event\b/i;

const mieteId = (numberId) => `ue_numbermonth_${numberId}_${MONAT}`;

function haltbarerLaeufer(runner) {
  const halte = [];
  const stoerungen = new Set();
  function eingriff(mandant, text) {
    if (stoerungen.has(mandant) && LESEN_AUS_NUTZUNGSEREIGNISSEN.test(text)) return { fehler: new Error(LESEFEHLER) };
    const stelle = halte.findIndex((halt) => halt.mandant === mandant && halt.muster.test(text));
    return stelle === -1 ? null : { halt: halte.splice(stelle, 1)[0] };
  }
  function sitzung(client) {
    const vorlauf = [];
    const zustand = { mandant: null, offen: true };
    async function nachholen() {
      zustand.offen = false;
      for (const [text, werte] of vorlauf.splice(0)) await client.query(text, werte);
    }
    return async (text, werte) => {
      if (MANDANT_GESETZT.test(text)) zustand.mandant = werte?.[0] ?? null;
      if (zustand.offen && VORLAUF.test(text)) {
        vorlauf.push([text, werte]);
        return { rows: [] };
      }
      const wirkung = eingriff(zustand.mandant, text);
      if (wirkung?.halt) {
        wirkung.halt.erreicht();
        await wirkung.halt.frei;
      }
      await nachholen();
      if (wirkung?.fehler) throw wirkung.fehler;
      return client.query(text, werte);
    };
  }
  const laeufer = {
    withClient: (arbeit) => runner.withClient((client) => arbeit({ ...client, query: sitzung(client) })),
  };
  function halte_(mandant, muster) {
    const halt = { mandant, muster };
    halt.erreichtVersprechen = new Promise((resolve) => {
      halt.erreicht = resolve;
    });
    halt.frei = new Promise((resolve) => {
      halt.freigeben = resolve;
    });
    halte.push(halt);
    return halt;
  }
  return {
    laeufer,
    halte: halte_,
    stoere: (mandant) => stoerungen.add(mandant),
    heile: (mandant) => stoerungen.delete(mandant),
  };
}

async function oeffneSpeicher(runner) {
  const store = makePgStoreMitSperre(runner);
  Object.assign(store, zustandsFunktionen(store), pflichtSchreibwegeVon(store));
  await store.init();
  return store;
}

function orchestratorAuf(store) {
  return makeProvisioningOrchestrator({
    store,
    config: withConfigNamespaces({ ...OHNE_EL_ZUGANG, paymentEnabled: true, maxNumbers: 5, maxNumbersPerTenant: 5 }),
    queue: makeMemoryQueue(),
    billing: {},
    metering: makeMetering({ store }),
    numberProvisioning: () => ({}),
    handleProvisionJob: async () => ({}),
    resolveProvisionRetry: () => ({ ok: false }),
    audit: () => {},
    recordProvisioningJob: () => null,
    markProvisioningJob: () => null,
    classifyQueuedProvisioningJobs: () => ({ close: [], hold: [], redrive: [] }),
    findNumber: (zustand, id) => zustand.numbers.find((nummer) => nummer.id === id) ?? null,
  });
}

async function zweiInstanzen(t) {
  t.mock.timers.enable({ apis: ["Date"], now: JETZT_MS });
  t.mock.method(console, "log", () => {});
  const fehlerausgabe = t.mock.method(console, "error", () => {});
  const { db, runner } = await makePgTestStore();
  for (const kunde of [KUNDE_X, KUNDE_Y]) {
    await db.query(MANDANT_SETZEN, [kunde]);
    await db.query(KUNDE_ANLEGEN, [kunde, PERIODENBEGINN_SEKUNDEN]);
  }
  const a = haltbarerLaeufer(runner);
  const storeA = await oeffneSpeicher(a.laeufer);
  const storeB = await oeffneSpeicher(runner);
  const mieten = async (kunde = KUNDE_X) => {
    await db.query(MANDANT_SETZEN, [kunde]);
    return (await db.query(MIETEN_SQL, [kunde])).rows.map((zeile) => zeile.id);
  };
  const meldungen = () => {
    const { calls } = fehlerausgabe.mock;
    return calls.map(({ arguments: teile }) => teile.map(String).join(" "));
  };
  return { db, a, storeA, storeB, lauf: orchestratorAuf(storeA), mieten, meldungen };
}

function aktiveNummer(store, id, tenantId = KUNDE_X) {
  const { numbers } = store.load();
  numbers.push({
    id,
    e164: `+1415555${String(numbers.length).padStart(4, "0")}`,
    provider: "telnyx",
    tenantId,
    status: "active",
    country: "US",
    providerNumberId: `pn_${id}`,
    monthlyCostCents: MIETE_CENT,
  });
}

function ersatzFuer(store, alt, ersatz) {
  aktiveNummer(store, alt);
  aktiveNummer(store, ersatz);
  store.load().provisioningJobs.push({
    id: `job_${ersatz}`,
    numberId: ersatz,
    tenantId: KUNDE_X,
    kind: NUMBER_SWAP_JOB,
    idempotencyKey: `tausch_${alt}`,
    status: "done",
    attempts: 0,
    lastError: null,
    createdAt: JETZT,
  });
}

const monatsbeleg = (numberId, tenantId = KUNDE_X) => ({
  id: mieteId(numberId),
  tenantId,
  callId: null,
  numberId,
  kind: USAGE_EVENT_KIND.NUMBER_MONTH,
  quantity: 1,
  costCents: MIETE_CENT,
  occurredAt: JETZT,
});

function vorDerFreigabe(t, versprechen, was) {
  return new Promise((resolve, reject) => {
    const abbruch = () => reject(new Error(`${was}: kein Ergebnis bis zur Zeitgrenze`));
    if (t.signal.aborted) return abbruch();
    t.signal.addEventListener("abort", abbruch, { once: true });
    Promise.resolve(versprechen)
      .then(resolve, reject)
      .finally(() => t.signal.removeEventListener("abort", abbruch));
  });
}

test("Bucht Instanz B den Monat der alten Nummer, bucht ein Lauf auf Instanz A fuer die aktive Ersatznummer im selben Monat keinen zweiten Beleg", GRENZE, async (t) => {
  const { storeA, storeB, lauf, mieten } = await zweiInstanzen(t);
  ersatzFuer(storeA, "num_alt", "num_ersatz");

  await storeB.recordUsageEventBestaetigt(monatsbeleg("num_alt"));
  const ergebnis = await lauf.settleDueNumberMonthMeters();

  assert.deepEqual(await mieten(), [mieteId("num_alt")], "der Platz der alten Nummer ist in diesem Monat schon bezahlt, die Ersatznummer kostet nicht noch einmal");
  assert.deepEqual(ergebnis, { gebucht: 0 }, "die Ersatznummer ist auf A nicht faellig, obwohl A den Beleg von B nie im eigenen Zustand hatte");
});

test("Steht der Monatsbeleg einer Nummer schon von Instanz B in der Tabelle, ist sie auf Instanz A nicht faellig", GRENZE, async (t) => {
  const { storeA, storeB, lauf, mieten } = await zweiInstanzen(t);
  aktiveNummer(storeA, "num_eins");

  await storeB.recordUsageEventBestaetigt(monatsbeleg("num_eins"));
  const ergebnis = await lauf.settleDueNumberMonthMeters({ tenantId: KUNDE_X });

  assert.deepEqual(ergebnis, { gebucht: 0 }, "A bucht den schon bezahlten Monat nicht noch einmal");
  assert.deepEqual(await mieten(), [mieteId("num_eins")]);
});

test("Ein Monatsbeleg, der nur im Zustand von Instanz A steht und nicht in der Tabelle, macht die Nummer nicht gebucht", GRENZE, async (t) => {
  const { storeA, lauf, mieten } = await zweiInstanzen(t);
  aktiveNummer(storeA, "num_spiegel");
  storeA.load().usageEvents.push({ ...monatsbeleg("num_spiegel"), stripeMeterSent: false });

  const ergebnis = await lauf.settleDueNumberMonthMeters({ tenantId: KUNDE_X });

  assert.deepEqual(ergebnis, { gebucht: 1 }, "die Faelligkeit kommt aus der Tabelle, nicht aus dem Zustand im Prozess");
  assert.deepEqual(await mieten(), [mieteId("num_spiegel")]);
});

test("Belege, die den Monat einer Nummer nicht bezahlen (Vormonat, andere Art, ohne Nummer), lassen sie faellig", GRENZE, async (t) => {
  const { db, storeA, lauf, mieten } = await zweiInstanzen(t);
  aktiveNummer(storeA, "num_offen");
  await db.query(MANDANT_SETZEN, [KUNDE_X]);
  await db.query(EREIGNIS_ANLEGEN, ["ue_numbermonth_num_offen_2027-02", KUNDE_X, "num_offen", USAGE_EVENT_KIND.NUMBER_MONTH, 1, VORMONAT]);
  await db.query(EREIGNIS_ANLEGEN, ["ue_andere_art", KUNDE_X, "num_offen", USAGE_EVENT_KIND.VOICE_MINUTE, 3, JETZT]);
  await db.query(EREIGNIS_ANLEGEN, ["ue_ohne_nummer", KUNDE_X, null, USAGE_EVENT_KIND.NUMBER_MONTH, 1, JETZT]);

  const ergebnis = await lauf.settleDueNumberMonthMeters({ tenantId: KUNDE_X });

  assert.deepEqual(ergebnis, { gebucht: 1 });
  assert.deepEqual(await mieten(), ["ue_numbermonth_num_offen_2027-02", mieteId("num_offen"), "ue_ohne_nummer"]);
});

test("Ist das Lesen der gebuchten Nummernmonate gestoert, bucht der Lauf fuer den Kunden nichts und meldet es; der naechste Lauf bucht genau einen Beleg", GRENZE, async (t) => {
  const { a, storeA, lauf, mieten, meldungen } = await zweiInstanzen(t);
  aktiveNummer(storeA, "num_stoerung");
  a.stoere(KUNDE_X);

  const gestoert = await lauf.settleDueNumberMonthMeters({ tenantId: KUNDE_X });

  assert.deepEqual(gestoert, { gebucht: 0 });
  assert.deepEqual(await mieten(), [], "ohne gelesene Belege wird nichts gebucht, im Zweifel lieber gar nicht als doppelt");
  assert.ok(
    meldungen().some((zeile) => zeile.startsWith(BUCHUNG_FEHLGESCHLAGEN)),
    `der Lauf meldet ${BUCHUNG_FEHLGESCHLAGEN}, bekommen: ${JSON.stringify(meldungen())}`,
  );

  a.heile(KUNDE_X);
  const geheilt = await lauf.settleDueNumberMonthMeters({ tenantId: KUNDE_X });

  assert.deepEqual(geheilt, { gebucht: 1 });
  assert.deepEqual(await mieten(), [mieteId("num_stoerung")]);
});

test("Scheitert im Lauf ueber alle Kunden das Lesen fuer Kunde X, bucht derselbe Lauf fuer Kunde Y genau einen Beleg", GRENZE, async (t) => {
  const { a, storeA, lauf, mieten, meldungen } = await zweiInstanzen(t);
  aktiveNummer(storeA, "num_x", KUNDE_X);
  aktiveNummer(storeA, "num_y", KUNDE_Y);
  a.stoere(KUNDE_X);

  await lauf.settleDueNumberMonthMeters();

  assert.deepEqual(await mieten(KUNDE_Y), [mieteId("num_y")], "der Fehler bei X haelt Y nicht auf");
  assert.deepEqual(await mieten(KUNDE_X), [], "fuer X wird ohne gelesene Belege nichts gebucht");
  assert.ok(meldungen().some((zeile) => zeile.startsWith(BUCHUNG_FEHLGESCHLAGEN)), `bekommen: ${JSON.stringify(meldungen())}`);
});

async function minutenBuchen(storeB, menge, kennung) {
  await storeB.recordUsageEventBestaetigt({
    id: `ue_nummernmiete_y_${kennung}`,
    tenantId: KUNDE_Y,
    callId: null,
    kind: USAGE_EVENT_KIND.VOICE_MINUTE,
    quantity: menge,
    costCents: 0,
    occurredAt: JETZT,
  });
}

const urteilFuerY = (storeA) =>
  storeA.withStoreLock(() => liesRestminuten({ store: storeA, minutenJeTarif: KONTINGENT_JE_TARIF, tenantId: KUNDE_Y, jetztMs: JETZT_MS }));

test("Haengt das Lesen der gebuchten Nummernmonate fuer Kunde X, bekommt ein ausgehender Anruf fuer Kunde Y unter der Speichersperre sein Minuten-Urteil vor der Freigabe", GRENZE, async (t) => {
  const { a, storeA, storeB, lauf, mieten } = await zweiInstanzen(t);
  aktiveNummer(storeA, "num_haengt", KUNDE_X);
  await minutenBuchen(storeB, 10, "zehn");
  const halt = a.halte(KUNDE_X, LESEN_AUS_NUTZUNGSEREIGNISSEN);
  const laufend = lauf.settleDueNumberMonthMeters();
  t.after(async () => {
    halt.freigeben();
    await laufend;
  });
  await vorDerFreigabe(t, halt.erreichtVersprechen, "das Lesen der gebuchten Nummernmonate fuer X");

  assert.equal(await vorDerFreigabe(t, urteilFuerY(storeA), "Urteil bei 10 von 30 Minuten"), KONTINGENT - 10, "10 von 30 Minuten: das Tor laesst zu, ohne auf X zu warten");
  await minutenBuchen(storeB, KONTINGENT - 10, "rest");
  assert.equal(await vorDerFreigabe(t, urteilFuerY(storeA), "Urteil bei 30 von 30 Minuten"), 0, "30 von 30 Minuten: das Tor lehnt ab (402 minutes), ohne auf X zu warten");

  halt.freigeben();
  await laufend;
  assert.deepEqual(await mieten(KUNDE_X), [mieteId("num_haengt")], "nach der Freigabe bucht der Lauf fuer X genau einen Beleg");
});

test("Zwei gleichzeitige Laeufe im selben Prozess fuer denselben Kunden mit alter Nummer und aktiver Ersatznummer buchen den Monat einmal", GRENZE, async (t) => {
  const { storeA, lauf, mieten } = await zweiInstanzen(t);
  ersatzFuer(storeA, "num_alt", "num_ersatz");

  await Promise.all([lauf.settleDueNumberMonthMeters({ tenantId: KUNDE_X }), lauf.settleDueNumberMonthMeters({ tenantId: KUNDE_X })]);

  assert.equal((await mieten()).length, 1, `genau ein Monatsbeleg fuer den Platz, bekommen: ${JSON.stringify(await mieten())}`);
});
