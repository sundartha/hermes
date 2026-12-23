import { EventEmitter } from "node:events";
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { handleProvisionJob, makeMemoryQueue, makeProvisioningOrchestrator, resolveProvisionRetry } from "../../src/nummern/eingang.ts";
import {
  makeDefaultState,
  recordProvisioningJob,
  markProvisioningJob,
  findNumber,
} from "../../src/store/state-ops.js";
import { NUMBER_STATUS, PROVISIONING_JOB_STATUS } from "../../src/begriffe/nummern.ts";
import { PROVIDER, PROVISION_NUMBER_JOB } from "../../src/begriffe/nummern-vergabe.ts";
import { config } from "../../src/config.ts";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { auftraegeIn, legeMandantAn, nummernIn, speicherMitNummern, warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const GEKAUFTE_E164 = "+12025550100";
const aenderungen = new EventEmitter();
let gemeldeteFehler = 0;

function makeFakeStore(state) {
  return {
    load: () => state,
    save() {},
    async withStoreLock(fn) {
      const snapshot = [...state.provisioningJobs];
      try {
        return await fn();
      } catch (e) {
        state.provisioningJobs = snapshot;
        throw e;
      }
    },
  };
}

function fakeHandleProvisionJob(s, queuedJob) {
  const number = findNumber(s, queuedJob.payload.numberId);
  if (number && number.status === NUMBER_STATUS.PROVISIONING) {
    number.status = NUMBER_STATUS.ACTIVE;
    number.e164 = GEKAUFTE_E164;
  }
  aenderungen.emit("aenderung");
  return { number };
}

function makeNumber(id, tenantId) {
  return { id, tenantId, status: NUMBER_STATUS.PROVISIONING, e164: null, country: "DE" };
}

function meteringStub() {
  const laeufe = [];
  const belege = [];
  return {
    laeufe,
    belege,
    recordNumberMonthMeter(number, nowIso) {
      belege.push([number, nowIso]);
    },
    recordDueNumberMonthMeters({ nowIso, tenantId, unterSperre }) {
      laeufe.push({ nowIso, tenantId });
      return unterSperre(() => ({ faellig: 0, gebucht: 0, ohnePreis: 0, fehler: 0 }));
    },
    nachzuholendeMandanten: () => [],
  };
}

function mitAktiverNummer(tenantId = "t1") {
  return withNumbers({ ...makeNumber(`num_aktiv_${tenantId}`, tenantId), status: NUMBER_STATUS.ACTIVE, e164: "+4915799990001" });
}

const SETUP_FEE_CENTS = 1500;

function localNumberSearch(countryCode) {
  return { countryCode, connectionId: config.telephony.telnyxConnectionId, type: "local" };
}

function recordedCalls(handler) {
  return handler.mock.calls.map(({ arguments: [, queuedJob, { opts, ...deps }] }) => ({
    numberId: queuedJob.payload.numberId,
    deps,
    opts,
  }));
}

function withNumbers(...numbers) {
  const s = makeDefaultState();
  s.numbers = numbers;
  return s;
}

function silenceErrors(t) {
  gemeldeteFehler = 0;
  return t.mock.method(console, "error", () => {
    gemeldeteFehler += 1;
    aenderungen.emit("aenderung");
  }).mock;
}

const bisFehlerGemeldet = (t) => warteBis(t, { quellen: [aenderungen] }, () => gemeldeteFehler > 0);

function loggedErrors(errorMock) {
  return errorMock.calls.map((call) => call.arguments.join(" "));
}

const nummerInDatenbank = async (db, id) => (await nummernIn(db)).find((nummer) => nummer.id === id);
const auftragZu = async (db, numberId) => {
  const auftrag = (await auftraegeIn(db)).find(({ id }) => id === `job_${numberId}`);
  return auftrag && { status: auftrag.status, lastError: auftrag.lastError };
};
const ERLEDIGT = { status: PROVISIONING_JOB_STATUS.DONE, lastError: null };

function makeOrchestrator(
  store,
  {
    paymentEnabled = false,
    metering = meteringStub(),
    handleProvisionJob: kaufen = fakeHandleProvisionJob,
    billing = {},
    numberProvisioning = () => ({}),
    konfig = {},
    redrive = [],
  } = {},
) {
  const queue = makeMemoryQueue();
  const orchestrator = makeProvisioningOrchestrator({
    store,
    config: withConfigNamespaces({
      ...OHNE_EL_ZUGANG,
      paymentEnabled,
      numberSetupFeeCents: SETUP_FEE_CENTS,
      paymentCurrency: "usd",
      ...konfig,
    }),
    queue,
    billing,
    metering,
    numberProvisioning,
    handleProvisionJob: kaufen,
    resolveProvisionRetry: () => ({ ok: false }),
    audit: () => {},
    recordProvisioningJob,
    markProvisioningJob,
    classifyQueuedProvisioningJobs: () => ({ close: [], hold: [], redrive }),
    findNumber,
  });
  return { orchestrator, queue };
}

test("PA-2: kein enqueue vor persistierter Job-Spur - persist-Fehler wird nicht verwaist gekauft", async (t) => {
  silenceErrors(t);
  const { store, db } = await speicherMitNummern({ numbers: [makeNumber("num1", "t1"), makeNumber("num2", "t2")] });
  await db.exec(`
    CREATE FUNCTION test_sperre() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
    CREATE TRIGGER test_sperre BEFORE INSERT ON provisioning_job FOR EACH ROW WHEN (NEW.number_id = 'num1') EXECUTE FUNCTION test_sperre();`);
  const { orchestrator } = makeOrchestrator(store);

  const res1 = await orchestrator.queueProvisioning("num1", "t1");
  assert.equal(res1.ok, false, "persist-Fehler -> {ok:false}");

  const res2 = await orchestrator.queueProvisioning("num2", "t2");
  assert.equal(res2.ok, true, "zweiter Tenant persistiert -> {ok:true}");
  await orchestrator.runProvisioningDrainExclusive();
  await store.drainFlushes();

  assert.equal((await nummerInDatenbank(db, "num2")).status, NUMBER_STATUS.ACTIVE, "num2 wurde gekauft");
  assert.deepEqual(await auftragZu(db, "num2"), ERLEDIGT);
  assert.equal((await nummerInDatenbank(db, "num1")).status, NUMBER_STATUS.PROVISIONING, "verwaiste num1 NICHT gekauft (nie enqueued)");
  assert.equal(await auftragZu(db, "num1"), undefined, "verwaiste num1 hat keine Job-Spur");
});

test("settleDueNumberMonthMeters wirft NIE (ein Store-Fehler beendet den stuendlichen Sweep nicht)", async () => {
  const s = mitAktiverNummer();
  const store = makeFakeStore(s);
  store.withStoreLock = async () => {
    throw new Error("Store nicht schreibbar");
  };
  const { orchestrator } = makeOrchestrator(store, { paymentEnabled: true });

  const res = await orchestrator.settleDueNumberMonthMeters();

  assert.deepEqual(res, { gebucht: 0 }, "der Fehler wird verschluckt, nicht geworfen");
});

test("settleDueNumberMonthMeters bucht auch mit PAYMENT_ENABLED=false die faelligen Nummernmonate", async () => {
  const s = mitAktiverNummer();
  const metering = meteringStub();
  const { orchestrator } = makeOrchestrator(makeFakeStore(s), { metering });

  const res = await orchestrator.settleDueNumberMonthMeters();

  assert.deepEqual(res, { gebucht: 0 });
  assert.equal(metering.laeufe.length, 1, "das Metering-Modul bucht die faelligen Nummernmonate, ohne Schalter");
});

test("settleDueNumberMonthMeters reicht die tenantId des Abo-Ereignisses durch, ohne tenantId je Kunde mit aktiver Nummer", async () => {
  const s = mitAktiverNummer("t2");
  const metering = meteringStub();
  const { orchestrator } = makeOrchestrator(makeFakeStore(s), { paymentEnabled: true, metering });

  await orchestrator.settleDueNumberMonthMeters({ tenantId: "t1" });
  await orchestrator.settleDueNumberMonthMeters();

  assert.deepEqual(
    metering.laeufe.map((o) => o.tenantId),
    ["t1", "t2"],
  );
  assert.ok(
    metering.laeufe.every((o) => typeof o.nowIso === "string"),
    "die Uhr wird vom Aufrufer gestellt und durchgereicht",
  );
});

test("Drain reicht Landessuche und Anbieter an den Kauf, aber kein Billing und keinen Haltebetrag", async () => {
  const { store } = await speicherMitNummern({
    numbers: [
      { ...makeNumber("num-fr", "t1"), country: "FR" },
      { ...makeNumber("num-us", "t2"), country: "US" },
    ],
  });
  const handler = mock.fn(async () => ({}));
  const billing = { name: "billing" };
  const provisioner = { name: "telnyx" };
  const providers = [];
  const { orchestrator } = makeOrchestrator(store, {
    paymentEnabled: true,
    billing,
    handleProvisionJob: handler,
    numberProvisioning: (provider) => {
      providers.push(provider);
      return provisioner;
    },
  });

  await orchestrator.queueProvisioning("num-fr", "t1");
  await orchestrator.queueProvisioning("num-us", "t2");
  await orchestrator.runProvisioningDrainExclusive();

  assert.deepEqual(providers, [PROVIDER.TELNYX]);
  const calls = recordedCalls(handler);
  assert.deepEqual(
    calls.map(({ numberId, opts }) => [numberId, opts]),
    [
      ["num-fr", localNumberSearch("US")],
      ["num-us", localNumberSearch("US")],
    ],
    "der Kauf bekommt keinen Haltebetrag und keine Waehrung, die Einrichtung bezahlt der Kunde auf der Stripe-Bezahlseite",
  );
  for (const { deps } of calls) {
    assert.equal(deps.billing, undefined, "der Kauf bekommt kein Billing");
    assert.equal(deps.provisioner, provisioner);
  }
});

for (const paymentEnabled of [true, false]) {
  test(`Monatsbeleg fuer die neu aktivierte Nummer mit PAYMENT_ENABLED=${paymentEnabled}`, async () => {
    const { store, db } = await speicherMitNummern({ numbers: [makeNumber("num1", "t1")] });
    const metering = meteringStub();
    const vorher = Date.now();
    const { orchestrator } = makeOrchestrator(store, { paymentEnabled, metering });

    await orchestrator.queueProvisioning("num1", "t1");
    await orchestrator.runProvisioningDrainExclusive();
    await store.drainFlushes();

    assert.equal(metering.belege.length, 1, "jeder Kauf bucht den ersten Nummernmonat, ohne Schalter");
    const [nummer, nowIso] = metering.belege[0];
    assert.equal(nummer.id, "num1");
    assert.equal(nummer.status, NUMBER_STATUS.ACTIVE);
    assert.ok(Date.parse(nowIso) >= vorher && Date.parse(nowIso) <= Date.now(), "Beleg traegt die Kaufzeit");
    assert.equal((await nummerInDatenbank(db, "num1")).status, NUMBER_STATUS.ACTIVE);
    assert.deepEqual(await auftragZu(db, "num1"), ERLEDIGT);
  });
}

test("Uebersprungener Job (Nummer schon aktiv oder weg) bucht keinen Monatsbeleg und wird done", async () => {
  const aktiv = { ...makeNumber("num-aktiv", "t1"), status: NUMBER_STATUS.ACTIVE, e164: "+12025550101" };
  const { store, db } = await speicherMitNummern({ numbers: [aktiv] });
  const metering = meteringStub();
  const { orchestrator, queue } = makeOrchestrator(store, { paymentEnabled: true, metering, handleProvisionJob });

  await orchestrator.queueProvisioning("num-aktiv", "t1");
  const weg = queue.enqueue({ kind: PROVISION_NUMBER_JOB, payload: { numberId: "num-weg" }, idempotencyKey: "provision_num-weg" });
  await orchestrator.runProvisioningDrainExclusive();
  await store.drainFlushes();

  assert.deepEqual(metering.belege, [], "der Monatsbeleg wird gar nicht erst aufgerufen");
  assert.deepEqual(await auftragZu(db, "num-aktiv"), ERLEDIGT);
  assert.equal(queue.jobStatus(weg), PROVISIONING_JOB_STATUS.DONE);
  assert.equal((await nummerInDatenbank(db, "num-aktiv")).e164, "+12025550101");
});

test("Fehlerpfad des Kaufs: Job failed mit Grund, gespeichert, Queue-Job failed, kein Monatsbeleg", async (t) => {
  const { store, db } = await speicherMitNummern({ numbers: [makeNumber("num1", "t1")] });
  const errors = silenceErrors(t);
  const metering = meteringStub();
  const { orchestrator, queue } = makeOrchestrator(store, {
    paymentEnabled: true,
    metering,
    handleProvisionJob: async () => {
      throw new Error("Telnyx 402: Guthaben leer");
    },
  });
  const einreihen = t.mock.method(queue, "enqueue");

  await orchestrator.queueProvisioning("num1", "t1");
  await orchestrator.runProvisioningDrainExclusive();
  await store.drainFlushes();

  assert.deepEqual(await auftragZu(db, "num1"), { status: PROVISIONING_JOB_STATUS.FAILED, lastError: "Telnyx 402: Guthaben leer" });
  const [eingereiht] = einreihen.mock.calls;
  const queueId = eingereiht.result;
  assert.equal(queue.jobStatus(queueId), PROVISIONING_JOB_STATUS.FAILED, "der Fehler erreicht die Queue");
  assert.deepEqual(metering.belege, []);
  assert.deepEqual(loggedErrors(errors), ["[provision-worker] Telnyx 402: Guthaben leer"]);
});

test("Queue-Job ohne Job-Spur: Kauf laeuft durch, ein Kauffehler wird mit seinem Grund gemeldet", async (t) => {
  const { store, db } = await speicherMitNummern({ numbers: [makeNumber("num1", "t1"), makeNumber("num2", "t1")] });
  const errors = silenceErrors(t);
  const { orchestrator, queue } = makeOrchestrator(store, {
    handleProvisionJob: async (state, queuedJob) => {
      if (queuedJob.payload.numberId === "num2") throw new Error("Telnyx 500");
      return fakeHandleProvisionJob(state, queuedJob);
    },
  });

  const ok = queue.enqueue({ kind: PROVISION_NUMBER_JOB, payload: { numberId: "num1" }, idempotencyKey: "ohne_spur_1" });
  const kaputt = queue.enqueue({ kind: PROVISION_NUMBER_JOB, payload: { numberId: "num2" }, idempotencyKey: "ohne_spur_2" });
  await orchestrator.runProvisioningDrainExclusive();
  await store.drainFlushes();

  assert.equal(queue.jobStatus(ok), PROVISIONING_JOB_STATUS.DONE);
  assert.equal((await nummerInDatenbank(db, "num1")).status, NUMBER_STATUS.ACTIVE);
  assert.equal(queue.jobStatus(kaputt), PROVISIONING_JOB_STATUS.FAILED);
  assert.deepEqual(loggedErrors(errors), ["[provision-worker] Telnyx 500"]);
});

test("Wurf im Monatsbeleg laesst den Job der gekauften Nummer done", async (t) => {
  const { store, db } = await speicherMitNummern({ numbers: [makeNumber("num1", "t1")] });
  const errors = silenceErrors(t);
  const metering = meteringStub();
  metering.recordNumberMonthMeter = () => {
    throw new Error("Ledger nicht schreibbar");
  };
  const { orchestrator, queue } = makeOrchestrator(store, { paymentEnabled: true, metering });
  const einreihen = t.mock.method(queue, "enqueue");

  await orchestrator.queueProvisioning("num1", "t1");
  await orchestrator.runProvisioningDrainExclusive();
  await store.drainFlushes();

  assert.equal((await nummerInDatenbank(db, "num1")).status, NUMBER_STATUS.ACTIVE, "die Nummer ist gekauft");
  assert.deepEqual(await auftragZu(db, "num1"), ERLEDIGT, "der Kauf traegt keinen Fehlergrund");
  const [eingereiht] = einreihen.mock.calls;
  const queueId = eingereiht.result;
  assert.equal(queue.jobStatus(queueId), PROVISIONING_JOB_STATUS.DONE);
  assert.deepEqual(loggedErrors(errors), ["[provision-worker] Monatsbeleg fehlgeschlagen: Ledger nicht schreibbar"]);
});

const REDRIVE_KONFIG = { provisioningEnabled: true, provisioningRedriveMaxAgeMs: 3600000 };

function abwarten() {
  return new Promise((resolve) => setImmediate(resolve));
}

test("K1-22: beim Start wird ein verwaister Nummernauftrag erneut eingereiht und gekauft", { timeout: ZEITGRENZE_MS }, async (t) => {
  const verwaist = { id: "job_num1", numberId: "num1", tenantId: "t1", idempotencyKey: "provision_num1" };
  const { store, db } = await speicherMitNummern({ numbers: [makeNumber("num1", "t1")], provisioningJobs: [verwaist] });
  store.besitzLage = undefined;
  const { orchestrator } = makeOrchestrator(store, { konfig: REDRIVE_KONFIG, redrive: [verwaist] });

  orchestrator.reconcileOrphanedProvisioning();
  await warteBis(t, { quellen: [aenderungen] }, () => findNumber(store.load(), "num1")?.status === NUMBER_STATUS.ACTIVE);
  await orchestrator.runProvisioningDrainExclusive();
  await store.drainFlushes();

  assert.equal((await nummerInDatenbank(db, "num1")).status, NUMBER_STATUS.ACTIVE);
});

test("K1-23: ohne verwaiste Nummernaufträge wird beim Start nichts abgearbeitet", async (t) => {
  const store = makeFakeStore(withNumbers(makeNumber("num1", "t1")));
  const { orchestrator, queue } = makeOrchestrator(store, { konfig: REDRIVE_KONFIG });
  const abfluss = t.mock.method(queue, "drain");

  orchestrator.reconcileOrphanedProvisioning();
  await abwarten();

  assert.equal(abfluss.mock.callCount(), 0);
});

test("K1-24: scheitert das erneute Einreihen beim Start, wird es gemeldet und nichts abgearbeitet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const errors = silenceErrors(t);
  const store = makeFakeStore(withNumbers(makeNumber("num1", "t1")));
  const verwaist = { id: "job1", numberId: "num1", tenantId: "t1", idempotencyKey: "provision_num1" };
  const { orchestrator, queue } = makeOrchestrator(store, { konfig: REDRIVE_KONFIG, redrive: [verwaist] });
  t.mock.method(queue, "enqueue", async () => {
    throw new Error("Warteschlange nicht erreichbar");
  });
  const abfluss = t.mock.method(queue, "drain");

  orchestrator.reconcileOrphanedProvisioning();
  await bisFehlerGemeldet(t);

  assert.deepEqual(loggedErrors(errors), ["[provision-redrive] Warteschlange nicht erreichbar"]);
  assert.equal(abfluss.mock.callCount(), 0);
});

test("K1-25: scheitert das Einreihen eines neuen Nummernauftrags, meldet queueProvisioning ok false, loggt den Fehler und lässt die Job-Spur für das Wiedereinreihen stehen", async (t) => {
  const errors = silenceErrors(t);
  const { store, db } = await speicherMitNummern({ numbers: [makeNumber("num1", "t1")] });
  const { orchestrator, queue } = makeOrchestrator(store);
  t.mock.method(queue, "enqueue", async () => {
    throw new Error("Warteschlange nicht erreichbar");
  });

  const res = await orchestrator.queueProvisioning("num1", "t1");

  assert.deepEqual(res, { ok: false, fehler: "persist_error" });
  assert.deepEqual(loggedErrors(errors), [
    "[provision] Job-Spur fehlgeschlagen: Warteschlange nicht erreichbar",
  ]);
  assert.deepEqual(await auftragZu(db, "num1"), { status: PROVISIONING_JOB_STATUS.QUEUED, lastError: null });
});

test("Steht die Nummer nicht oder nur bei einem anderen Mandanten in der Datenbank, meldet queueProvisioning persist_error und reiht nichts ein", async (t) => {
  silenceErrors(t);
  const { store, db } = await speicherMitNummern({ numbers: [makeNumber("num1", "t1"), makeNumber("num2", "t2")] });
  const { orchestrator, queue } = makeOrchestrator(store);
  const einreihen = t.mock.method(queue, "enqueue");

  for (const numberId of ["num_unbekannt", "num2"])
    assert.deepEqual(await orchestrator.queueProvisioning(numberId, "t1"), { ok: false, fehler: "persist_error" }, numberId);

  assert.equal(einreihen.mock.callCount(), 0, "ein eingereihter Auftrag ohne Nummer kauft ins Leere");
  assert.deepEqual(await auftraegeIn(db), []);
});

test("Ist die Warteschlange beim Abarbeiten nach dem Einreihen nicht erreichbar, wird der Fehler mit [provision-drain] geloggt und der Kauf bleibt eingereiht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const errors = silenceErrors(t);
  const { store, db } = await speicherMitNummern({});
  await legeMandantAn(store, "t1");
  const queue = makeMemoryQueue();
  t.mock.method(queue, "drain", async () => {
    throw new Error("Warteschlange nicht erreichbar");
  });
  const orchestrator = makeProvisioningOrchestrator({
    store,
    config: withConfigNamespaces({
      ...OHNE_EL_ZUGANG,
      paymentEnabled: false,
      provisioningEnabled: true,
      maxNumbers: 5,
      maxNumbersPerTenant: 5,
    }),
    queue,
    billing: {},
    metering: meteringStub(),
    numberProvisioning: () => ({}),
    handleProvisionJob: fakeHandleProvisionJob,
    resolveProvisionRetry,
    audit: () => {},
    recordProvisioningJob,
    markProvisioningJob,
    classifyQueuedProvisioningJobs: () => ({ close: [], hold: [], redrive: [] }),
    findNumber,
  });

  const res = await orchestrator.triggerTenantProvisioning("t1");
  await bisFehlerGemeldet(t);

  assert.equal(res.ok, true);
  assert.equal(res.wert.reason, "queued");
  assert.deepEqual(loggedErrors(errors), ["[provision-drain] Warteschlange nicht erreichbar"]);
  assert.deepEqual(await auftragZu(db, res.wert.numberId), { status: PROVISIONING_JOB_STATUS.QUEUED, lastError: null });
});

function makeOrchestratorMitSchliessen(store, erledigt) {
  const orchestrator = makeProvisioningOrchestrator({
    store,
    config: withConfigNamespaces({ ...OHNE_EL_ZUGANG, ...REDRIVE_KONFIG }),
    queue: makeMemoryQueue(),
    billing: {},
    metering: meteringStub(),
    numberProvisioning: () => ({}),
    handleProvisionJob: fakeHandleProvisionJob,
    resolveProvisionRetry: () => ({ ok: false }),
    audit: () => {},
    recordProvisioningJob,
    markProvisioningJob: () => {
      throw new Error("Store nicht schreibbar");
    },
    classifyQueuedProvisioningJobs: () => ({ close: [erledigt], hold: [], redrive: [] }),
    findNumber,
  });
  return { orchestrator };
}

test("Scheitert das Abschliessen erledigter Nummernauftraege beim Start, wird die Meldung mit [provision-reconcile] close: geloggt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const errors = silenceErrors(t);
  const store = makeFakeStore(withNumbers(makeNumber("num1", "t1")));
  const erledigt = { id: "job1", numberId: "num1", tenantId: "t1", idempotencyKey: "provision_num1" };
  const { orchestrator } = makeOrchestratorMitSchliessen(store, erledigt);

  orchestrator.reconcileOrphanedProvisioning();
  await bisFehlerGemeldet(t);

  assert.deepEqual(loggedErrors(errors), ["[provision-reconcile] close: Store nicht schreibbar"]);
});

test("Scheitert die Monatsbuchung der Nummern, wird die Meldung mit [number-month] Buchung fehlgeschlagen: geloggt und nichts gebucht", async (t) => {
  const errors = silenceErrors(t);
  const metering = meteringStub();
  metering.recordDueNumberMonthMeters = () => {
    throw new Error("Store nicht schreibbar");
  };
  const { orchestrator } = makeOrchestrator(makeFakeStore(mitAktiverNummer()), {
    paymentEnabled: true,
    metering,
  });

  const res = await orchestrator.settleDueNumberMonthMeters();

  assert.deepEqual(res, { gebucht: 0 });
  assert.deepEqual(loggedErrors(errors), ["[number-month] Buchung fehlgeschlagen: Store nicht schreibbar"]);
});

test("settleDueNumberMonthMeters bucht zum Zeitpunkt der Uhr des Dienstes", async (t) => {
  const buchungszeit = "2026-11-24T08:15:00.000Z";
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(buchungszeit) });
  const metering = meteringStub();
  const { orchestrator } = makeOrchestrator(makeFakeStore(mitAktiverNummer()), { paymentEnabled: true, metering });

  await orchestrator.settleDueNumberMonthMeters();

  assert.deepEqual(metering.laeufe, [{ nowIso: buchungszeit, tenantId: "t1" }]);
});

test("Der Monatsbeleg einer neu gekauften Nummer traegt den Zeitpunkt der Uhr des Dienstes", async (t) => {
  const zeitpunkt = "2026-11-24T08:15:00.000Z";
  const { store } = await speicherMitNummern({ numbers: [makeNumber("num1", "t1")] });
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(zeitpunkt) });
  const metering = meteringStub();
  const { orchestrator } = makeOrchestrator(store, { paymentEnabled: true, metering });

  await orchestrator.queueProvisioning("num1", "t1");
  await orchestrator.runProvisioningDrainExclusive();

  assert.deepEqual(metering.belege.map(([nummer, gebuchtAm]) => [nummer.id, gebuchtAm]), [["num1", zeitpunkt]]);
});
