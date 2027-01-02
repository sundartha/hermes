import assert from "node:assert/strict";
import { test } from "node:test";

import { config as basisKonfiguration } from "../../src/config.ts";
import { createQueue, handleProvisionJob, makeProvisioningOrchestrator, resolveProvisionRetry } from "../../src/nummern/eingang.ts";
import { findNumber } from "../../src/begriffe/eingang.ts";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { mitAusgang } from "../gemeinsam/auftrag-ausgang.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { fakeBilling, makeConfigOverrides } from "../helpers.js";
import { BESTELLSTATUS } from "../helpers/telnyx-bestellungen.js";
import { legeNummernAn, makePgStoreMitSperre, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const { withConfigOverrides } = makeConfigOverrides(basisKonfiguration);
const MANDANT = "t_kauf_frisch";
const NUMMER_ID = "num_kauf_frisch";
const REFERENZ = `hermes-${NUMMER_ID}`;
const SCHLUESSEL = `provision_${NUMMER_ID}`;
const AUFTRAG_ID = `job_${NUMMER_ID}`;
const E164 = "+12025550166";
const LEHNT_AB = "Anbieter lehnt ab";
const PAYLOAD = { numberId: NUMMER_ID, tenantId: MANDANT };

const konfiguration = withConfigNamespaces({
  ...OHNE_EL_ZUGANG,
  paymentEnabled: false,
  provisioningEnabled: true,
  maxNumbersPerTenant: 1,
  provisioningRedriveMaxAgeMs: 3_600_000,
  geoEnabled: false,
  provisioningCountry: "US",
  forceNumberCountry: "",
});

const neueWarteschlange = () => withConfigOverrides({ queueBackend: "memory" }, () => createQueue());

function nacheinander(db) {
  let kette = Promise.resolve();
  return (arbeit) => {
    const lauf = kette.then(() => arbeit(db));
    kette = lauf.catch(() => {});
    return lauf;
  };
}

function anbieter() {
  const stand = { suchen: 0, nachfragen: 0, bestellungen: [], beiTelnyx: [], bestelle: async () => {} };
  stand.provisioner = {
    searchNumbers: async () => {
      stand.suchen += 1;
      return [{ e164: E164 }];
    },
    bestellungenZurReferenz: async () => {
      stand.nachfragen += 1;
      return stand.beiTelnyx;
    },
    orderNumber: async ({ e164, customerReference }) => {
      stand.bestellungen.push(customerReference);
      await stand.bestelle();
      stand.beiTelnyx = [{ status: BESTELLSTATUS.ERFOLG, e164, providerNumberId: "pn_frisch" }];
      return { e164, providerNumberId: "pn_frisch" };
    },
  };
  return stand;
}

async function aufbau(t) {
  for (const art of ["log", "warn", "error"]) t.mock.method(console, art, () => {});
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const allein = nacheinander(db);
  await makePgStoreMitSperre({ withClient: allein }).init();
  const telnyx = anbieter();
  const belege = [];

  async function server(warteschlange) {
    const { queue, ausgang } = mitAusgang(warteschlange);
    const store = makePgStoreMitSperre({ withClient: allein });
    await store.init();
    const orchestrator = makeProvisioningOrchestrator({
      store,
      config: konfiguration,
      queue,
      billing: fakeBilling(),
      metering: { recordNumberMonthMeter: (nummer) => belege.push(nummer.id) },
      numberProvisioning: () => telnyx.provisioner,
      handleProvisionJob,
      resolveProvisionRetry,
      audit: () => {},
      findNumber,
    });
    return { store, orchestrator, queue, ausgang };
  }

  const imMandanten = (arbeit) =>
    allein(async () => {
      await db.query("SELECT set_config('app.current_tenant', $1, false)", [MANDANT]);
      return arbeit();
    });
  const einzige = async (sql) => ({ ...(await imMandanten(() => db.query(sql))).rows[0] });

  return {
    telnyx,
    belege,
    server,
    stoere: (stoerung) => stoereDatenbank(t, (text) => allein((verbindung) => verbindung.query(text)), stoerung),
    ausfuehren: (sql) => imMandanten(() => db.exec(sql)),
    anlegen: (bestand) => imMandanten(() => legeNummernAn(db, bestand)),
    nummer: () => einzige("SELECT status, e164 FROM number"),
    auftrag: () => einzige("SELECT id, status FROM provisioning_job"),
  };
}

const nummerInEinrichtung = { numbers: [{ id: NUMMER_ID, tenantId: MANDANT, status: "provisioning", country: "US" }] };
const mitAuftrag = { ...nummerInEinrichtung, provisioningJobs: [{ id: AUFTRAG_ID, tenantId: MANDANT, numberId: NUMMER_ID }] };

async function verarbeite({ orchestrator, queue, ausgang, store }, payload = PAYLOAD) {
  const id = queue.enqueue({ kind: "provision_number", payload, idempotencyKey: SCHLUESSEL });
  await orchestrator.runProvisioningDrainExclusive();
  await Promise.allSettled([store.schreibvorgaengeAbwarten()]);
  return ausgang(id);
}

async function sperren(umgebung, tabelle, status) {
  await umgebung.ausfuehren(`
    CREATE FUNCTION test_sperre() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
    CREATE TRIGGER test_sperre BEFORE UPDATE ON ${tabelle} FOR EACH ROW WHEN (NEW.status = '${status}') EXECUTE FUNCTION test_sperre();`);
  return () => umgebung.ausfuehren(`DROP TRIGGER test_sperre ON ${tabelle}`);
}

const GEKAUFT = { status: "active", e164: E164 };
const OFFEN = { status: "provisioning", e164: null };

test("Server B kauft die Nummer, die Server A nach dem Start von B angelegt und eingereiht hat", async (t) => {
  const umgebung = await aufbau(t);
  const gemeinsam = neueWarteschlange();
  const b = await umgebung.server(gemeinsam);
  await umgebung.anlegen(nummerInEinrichtung);
  const a = await umgebung.server(gemeinsam);
  assert.equal((await a.orchestrator.queueProvisioning(NUMMER_ID, MANDANT)).ok, true);

  await b.orchestrator.runProvisioningDrainExclusive();
  await b.store.schreibvorgaengeAbwarten();

  assert.deepEqual(umgebung.telnyx.bestellungen, [REFERENZ], "genau eine Bestellung mit der Referenz der Nummer");
  assert.deepEqual(await umgebung.nummer(), GEKAUFT);
  assert.deepEqual(await umgebung.auftrag(), { id: AUFTRAG_ID, status: "done" });
});

const LESEAUSFAELLE = [
  ["die Nummern", { tabelle: "number", bei: "lesen" }],
  ["der Mandant", { tabelle: "tenant", bei: "lesen" }],
];

for (const [was, ausfall] of LESEAUSFAELLE) {
  test(`Nicht lesbar (${was}): keine Anfrage beim Anbieter, der Auftrag der Warteschlange gilt als gescheitert`, async (t) => {
    const umgebung = await aufbau(t);
    await umgebung.anlegen(mitAuftrag);
    const b = await umgebung.server(neueWarteschlange());
    const stoerung = await umgebung.stoere(ausfall);

    const status = await verarbeite(b);
    await stoerung.beheben();

    const { suchen, nachfragen, bestellungen } = umgebung.telnyx;
    assert.deepEqual({ suchen, nachfragen, bestellungen }, { suchen: 0, nachfragen: 0, bestellungen: [] });
    assert.equal(status, "failed", "nur ein gescheiterter Auftrag wird von der Warteschlange wiederholt");
    assert.deepEqual(await umgebung.nummer(), OFFEN);
  });
}

const UNVOLLSTAENDIGE_KAUFAUFTRAEGE = [
  ["ohne Nummer", { tenantId: MANDANT }],
  ["mit leerer Nummer", { numberId: "", tenantId: MANDANT }],
  ["ohne Mandant", { numberId: NUMMER_ID }],
  ["mit leerem Mandanten", { numberId: NUMMER_ID, tenantId: "" }],
  ["ohne Nummer und Mandant", {}],
];

for (const [was, payload] of UNVOLLSTAENDIGE_KAUFAUFTRAEGE) {
  test(`Kaufauftrag ${was}: keine Anfrage beim Anbieter, der Auftrag gilt als gescheitert und nicht als erledigt`, async (t) => {
    const umgebung = await aufbau(t);
    await umgebung.anlegen(mitAuftrag);
    const b = await umgebung.server(neueWarteschlange());

    const warteschlange = await verarbeite(b, payload);

    const { suchen, nachfragen, bestellungen } = umgebung.telnyx;
    assert.deepEqual({ suchen, nachfragen, bestellungen }, { suchen: 0, nachfragen: 0, bestellungen: [] });
    assert.equal(warteschlange, "failed", "nur ein gescheiterter Auftrag wird von der Warteschlange wiederholt");
    assert.equal((await umgebung.auftrag()).status, "queued", "gekauft ist nichts, der Auftrag des Kunden bleibt offen");
  });
}

test("Ist die Nummer in der Datenbank schon aktiv, bestellt ein Server mit altem Stand nicht und schliesst den Auftrag", async (t) => {
  const umgebung = await aufbau(t);
  await umgebung.anlegen(mitAuftrag);
  const b = await umgebung.server(neueWarteschlange());
  await umgebung.ausfuehren(`UPDATE number SET status = 'active', e164 = '${E164}', provider_number_id = 'pn_frisch'`);

  assert.equal(await verarbeite(b), "done");

  assert.deepEqual(umgebung.telnyx.bestellungen, []);
  assert.deepEqual(await umgebung.nummer(), GEKAUFT);
  assert.equal((await umgebung.auftrag()).status, "done");
  assert.deepEqual(umgebung.belege, [], "den ersten Nummernmonat hat schon der andere Server gebucht");
});

test("Hat der Kunde die Nummer freigegeben, waehrend ihr Kaufauftrag noch offen war, bestellt der naechste Lauf nichts und schliesst den Auftrag", async (t) => {
  const umgebung = await aufbau(t);
  await umgebung.anlegen(mitAuftrag);
  const b = await umgebung.server(neueWarteschlange());
  await umgebung.ausfuehren("UPDATE number SET status = 'released', e164 = NULL");

  assert.equal(await verarbeite(b), "done");

  const { suchen, bestellungen } = umgebung.telnyx;
  assert.deepEqual({ suchen, bestellungen }, { suchen: 0, bestellungen: [] }, "eine freigegebene Nummer wird nicht gekauft");
  assert.deepEqual(await umgebung.nummer(), { status: "released", e164: null });
  assert.equal((await umgebung.auftrag()).status, "done", "sonst holt die Warteschlange den Auftrag bei jedem Takt wieder heraus");
  assert.deepEqual(umgebung.belege, [], "kein Nummernmonat fuer eine freigegebene Nummer");
});

test("Waehrend A kauft, laesst B den Auftrag offen; scheitert A, steht er auf failed und bleibt es bei der Wiederholung", { timeout: 60_000 }, async (t) => {
  const umgebung = await aufbau(t);
  await umgebung.anlegen(mitAuftrag);
  const a = await umgebung.server(neueWarteschlange());
  const b = await umgebung.server(neueWarteschlange());
  const bestellt = Promise.withResolvers();
  const antwort = Promise.withResolvers();
  umgebung.telnyx.bestelle = () => {
    bestellt.resolve();
    return antwort.promise;
  };

  const kaufVonA = verarbeite(a);
  await bestellt.promise;
  await verarbeite(b);
  const waehrenddessen = await umgebung.auftrag();
  antwort.reject(new Error(LEHNT_AB));

  assert.equal(await kaufVonA, "failed");
  assert.equal(waehrenddessen.status, "queued", "der Kauf von A kann noch scheitern, der Auftrag ist nicht erledigt");
  assert.equal((await umgebung.auftrag()).status, "failed");
  await verarbeite(a);
  await verarbeite(b);
  assert.equal((await umgebung.auftrag()).status, "failed", "eine uebersprungene Wiederholung macht aus dem gescheiterten Kauf keinen erledigten");
  assert.deepEqual(umgebung.telnyx.bestellungen, [REFERENZ]);
});

test("Ist die Bestellung beim Anbieter noch offen, bleibt der Auftrag offen, und der naechste Lauf uebernimmt sie ohne neue Bestellung", async (t) => {
  const umgebung = await aufbau(t);
  await umgebung.anlegen(mitAuftrag);
  const b = await umgebung.server(neueWarteschlange());
  umgebung.telnyx.beiTelnyx = [{ status: BESTELLSTATUS.OFFEN, e164: E164 }];

  await verarbeite(b);

  assert.equal((await umgebung.auftrag()).status, "queued");
  assert.deepEqual(await umgebung.nummer(), OFFEN);
  umgebung.telnyx.beiTelnyx = [{ status: BESTELLSTATUS.ERFOLG, e164: E164, providerNumberId: "pn_frisch" }];
  await verarbeite(b);
  assert.equal((await umgebung.auftrag()).status, "done");
  assert.deepEqual(await umgebung.nummer(), GEKAUFT);
  assert.deepEqual(umgebung.telnyx.bestellungen, []);
});

test("Laesst sich done nach dem Kauf nicht schreiben, scheitert der Lauf, der Auftrag wird nicht failed, und ein anderer Server schliesst ihn ohne zweite Bestellung", async (t) => {
  const umgebung = await aufbau(t);
  await umgebung.anlegen(mitAuftrag);
  const a = await umgebung.server(neueWarteschlange());
  const b = await umgebung.server(neueWarteschlange());
  const entsperren = await sperren(umgebung, "provisioning_job", "done");

  assert.equal(await verarbeite(a), "failed", "die Warteschlange wiederholt nur gescheiterte Auftraege");

  assert.equal((await umgebung.auftrag()).status, "queued");
  assert.deepEqual(await umgebung.nummer(), GEKAUFT);
  assert.deepEqual(umgebung.belege, [NUMMER_ID], "der erste Nummernmonat ist gebucht");
  await entsperren();
  assert.equal(await verarbeite(b), "done");
  assert.equal((await umgebung.auftrag()).status, "done");
  assert.deepEqual(umgebung.telnyx.bestellungen, [REFERENZ]);
  assert.deepEqual(umgebung.belege, [NUMMER_ID]);
});

test("Laesst sich die gekaufte Nummer nicht schreiben, gilt der Auftrag nicht als erledigt, und die Wiederholung bringt beides ohne zweite Bestellung zu Ende", async (t) => {
  const umgebung = await aufbau(t);
  await umgebung.anlegen(mitAuftrag);
  const a = await umgebung.server(neueWarteschlange());
  const entsperren = await sperren(umgebung, "number", "active");

  assert.equal(await verarbeite(a), "failed");

  assert.notEqual((await umgebung.auftrag()).status, "done", "die Nummer steht in der Datenbank noch auf provisioning");
  assert.deepEqual(await umgebung.nummer(), OFFEN);
  await entsperren();
  assert.equal(await verarbeite(a), "done");
  assert.equal((await umgebung.auftrag()).status, "done");
  assert.deepEqual(await umgebung.nummer(), GEKAUFT);
  assert.deepEqual(umgebung.telnyx.bestellungen, [REFERENZ]);
});
