import assert from "node:assert/strict";
import { test } from "node:test";

import { runStuendlicherAbgleich } from "../../src/billing/eingang.ts";
import { config as basisKonfiguration } from "../../src/config.ts";
import { createQueue, handleProvisionJob, makeProvisioningOrchestrator, resolveProvisionRetry, runNummernAbgleich } from "../../src/nummern/eingang.ts";
import { makeOnboardRoutes } from "../../src/routes/api-onboard.js";
import { classifyQueuedProvisioningJobs, findNumber, markProvisioningJob, recordProvisioningJob, speicherBereiche } from "../../src/store.js";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { fakeBilling, makeConfigOverrides } from "../helpers.js";
import { BESTELLSTATUS } from "../helpers/telnyx-bestellungen.js";
import { operatorAuthPassThrough, startRouterApp } from "../operator-route-app.js";
import { legeNummernAn, makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const { withConfigOverrides } = makeConfigOverrides(basisKonfiguration);
const MANDANT = "t_ausloesen";
const FREMDER_MANDANT = "t_ausloesen_fremd";
const NUMMER_ID = "num_ausloesen";
const AUFTRAG_ID = `job_${NUMMER_ID}`;
const E164 = "+12025550167";
const NUMMERN = "SELECT id, status FROM number";
const AUFTRAEGE = "SELECT id, number_id FROM provisioning_job";
const VERMERK = `SELECT number_provision_skip_reason AS grund, number_provision_skip_at IS NOT NULL AS mit_zeitpunkt FROM tenant WHERE id = '${MANDANT}'`;
const ABO_LESEN = /^\s*SELECT[\s\S]*\babo_zustand\b[\s\S]*FROM tenant\b/;
const ABO_BEENDEN = "UPDATE tenant SET abo_zustand = 'beendet', status = 'suspended', suspended_at = now(), stand = stand + 1;";
const OFFENER_KAUF = {
  numbers: [{ id: NUMMER_ID, tenantId: MANDANT, status: "provisioning", country: "US" }],
  provisioningJobs: [{ id: AUFTRAG_ID, tenantId: MANDANT, numberId: NUMMER_ID }],
};

const konfiguration = (maxNumbers) =>
  withConfigNamespaces({
    ...OHNE_EL_ZUGANG,
    paymentEnabled: false,
    provisioningEnabled: true,
    maxNumbers,
    maxNumbersPerTenant: 1,
    provisioningRedriveMaxAgeMs: 3_600_000,
    geoEnabled: false,
    provisioningCountry: "US",
    forceNumberCountry: "",
  });

function nacheinander() {
  let kette = Promise.resolve();
  return (arbeit) => {
    const lauf = kette.then(arbeit);
    kette = lauf.catch(() => {});
    return lauf;
  };
}

function anbieter() {
  const stand = { anfragen: 0, bestellungen: [], beiTelnyx: [] };
  stand.provisioner = {
    searchNumbers: async () => {
      stand.anfragen += 1;
      return [{ e164: E164 }];
    },
    bestellungenZurReferenz: async (referenz) => {
      stand.anfragen += 1;
      return stand.beiTelnyx.filter(({ customerReference }) => customerReference === referenz);
    },
    orderNumber: async ({ e164, customerReference }) => {
      stand.anfragen += 1;
      stand.bestellungen.push(customerReference);
      stand.beiTelnyx.push({ customerReference, status: BESTELLSTATUS.ERFOLG, e164, providerNumberId: "pn_ausloesen" });
      return { e164, providerNumberId: "pn_ausloesen" };
    },
  };
  return stand;
}

const abgleiche = (store, orchestrator) => ({
  stundenabgleich: () =>
    runNummernAbgleich({
      bereiche: speicherBereiche(store),
      provision: orchestrator.triggerTenantProvisioning,
      numberProvisioner: null,
      auditStore: { record: async () => {} },
      eigeneVerbindung: () => null,
    }),
  bestellungsabgleich: () =>
    runStuendlicherAbgleich({
      store,
      bereiche: speicherBereiche(store),
      provision: orchestrator.triggerTenantProvisioning,
      anrufe: async () => {},
      billing: { listEvents: async () => [] },
      abgleichDeps: {},
    }),
});

async function aufbau(t, { maxNumbers = 50 } = {}) {
  for (const art of ["log", "warn", "error"]) t.mock.method(console, art, () => {});
  const db = await pgliteAlsRolleOhneSuperuser();
  const allein = nacheinander();
  const imMandanten = (tenantId, arbeit) =>
    allein(async () => {
      await db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);
      return arbeit();
    });
  await makePgStoreMitSperre({ withClient: (arbeit) => allein(() => arbeit(db)) }).init();
  await imMandanten(MANDANT, () => db.query("INSERT INTO tenant (id, status, kyc_level, country) VALUES ($1, 'active', 'card', 'US')", [MANDANT]));
  const telnyx = anbieter();

  async function server() {
    const stoerung = { bei: null };
    const eingriff = { vorNummernanlage: null, beiAnkunft: null, beimLesenDesAbos: null };
    const query = async (text, werte) => {
      if (/^\s*INSERT INTO number\b/.test(text)) {
        const eingreifen = eingriff.vorNummernanlage;
        eingriff.vorNummernanlage = null;
        await eingreifen?.();
      }
      if (ABO_LESEN.test(text)) {
        const eingreifen = eingriff.beimLesenDesAbos;
        eingriff.beimLesenDesAbos = null;
        eingreifen?.();
      }
      if (stoerung.bei?.test(text)) throw new Error("Datenbank antwortet nicht");
      return db.query(text, werte);
    };
    const store = makePgStoreMitSperre({ withClient: (arbeit) => allein(() => arbeit({ query, exec: (sql) => db.exec(sql) })) });
    await store.init();
    const config = konfiguration(maxNumbers);
    const orchestrator = makeProvisioningOrchestrator({
      store,
      config,
      queue: withConfigOverrides({ queueBackend: "memory" }, () => createQueue()),
      billing: fakeBilling(),
      metering: {
        recordNumberMonthMeter: () => {},
        recordDueNumberMonthMeters: async () => ({ faellig: 0, gebucht: 0, ohnePreis: 0, fehler: 0 }),
      },
      numberProvisioning: () => telnyx.provisioner,
      handleProvisionJob,
      resolveProvisionRetry,
      audit: () => {},
      recordProvisioningJob,
      markProvisioningJob,
      classifyQueuedProvisioningJobs,
      findNumber,
    });
    const meldeAnkunft = (_req, _res, next) => {
      eingriff.beiAnkunft?.();
      next();
    };
    const operatorAuth = { ...operatorAuthPassThrough(), adminMw: meldeAnkunft };
    const app = await startRouterApp(makeOnboardRoutes({ store, config, audit: () => {}, provisioning: orchestrator, operatorAuth }));
    t.after(app.close);
    const senden = async (pfad) => {
      const antwort = await abrufMitFrist(`${app.base}${pfad}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId: MANDANT }),
      });
      return { ...(await antwort.json()), status: antwort.status };
    };
    const ausloesen = () => senden("/api/onboard/retry");
    const anmelden = () => senden("/api/onboard");
    const waehrendDerNummernanlage = (anfrage) =>
      new Promise((fertig, gescheitert) => {
        eingriff.vorNummernanlage = async () => {
          const angekommen = new Promise((weiter) => (eingriff.beiAnkunft = weiter));
          anfrage().then(fertig, gescheitert);
          await angekommen;
          await new Promise((weiter) => setImmediate(weiter));
        };
      });
    const newsletterEmpfaengerWaehrendDesLesens = () => {
      eingriff.beimLesenDesAbos = () =>
        store.addNewsletterRecipient(MANDANT, { email: "freund@example.test", tokenHash: "h", tokenExpiresAt: "2027-01-01T00:00:00.000Z", unsubToken: "u" });
    };
    const abarbeiten = async () => {
      await new Promise((weiter) => setImmediate(weiter));
      await orchestrator.runProvisioningDrainExclusive();
      await orchestrator.runProvisioningDrainExclusive();
      await store.drainFlushes();
    };
    return { stoerung, ausloesen, anmelden, waehrendDerNummernanlage, ...abgleiche(store, orchestrator), newsletterEmpfaengerWaehrendDesLesens, abarbeiten };
  }

  return {
    telnyx,
    server,
    ausfuehren: (sql) => imMandanten(MANDANT, () => db.exec(sql)),
    lesen: async (sql) => (await imMandanten(MANDANT, () => db.query(sql))).rows.map((zeile) => ({ ...zeile })),
    anlegen: (bestand, tenantId = MANDANT) => imMandanten(tenantId, () => legeNummernAn(db, bestand)),
  };
}

async function eineGekaufteNummer({ lesen, telnyx }, antwort) {
  assert.deepEqual(await lesen(NUMMERN), [{ id: antwort.numberId, status: "active" }]);
  assert.deepEqual(await lesen(AUFTRAEGE), [{ id: antwort.jobId, number_id: antwort.numberId }]);
  assert.deepEqual(telnyx.bestellungen, [`hermes-${antwort.numberId}`], "genau eine Bestellung mit der Referenz der Nummer");
}

test("Hat Server A fuer den Kunden gekauft, lehnt Server B den Anstoss mit already_provisioned ab und fragt den Anbieter nichts", async (t) => {
  const umgebung = await aufbau(t);
  const a = await umgebung.server();
  const b = await umgebung.server();
  const gekauft = await a.ausloesen();
  await a.abarbeiten();
  const { anfragen } = umgebung.telnyx;

  assert.deepEqual(await b.ausloesen(), { status: 409, error: "already_provisioned" });
  await b.abarbeiten();

  assert.equal(umgebung.telnyx.anfragen, anfragen);
  await eineGekaufteNummer(umgebung, gekauft);
});

test("Hat Server A Nummer und Auftrag angelegt und nicht gekauft, setzt Server B genau diesen Kauf fort", async (t) => {
  const umgebung = await aufbau(t);
  const b = await umgebung.server();
  await umgebung.anlegen(OFFENER_KAUF);

  const antwort = await b.ausloesen();
  await b.abarbeiten();

  assert.deepEqual(antwort, { status: 200, tenantId: MANDANT, numberId: NUMMER_ID, reason: "redrive", jobId: AUFTRAG_ID });
  await eineGekaufteNummer(umgebung, antwort);
});

test("Hat Server A den Kauf aufgegeben, kauft Server B fuer diesen Kunden nicht", async (t) => {
  const umgebung = await aufbau(t);
  const b = await umgebung.server();
  await umgebung.anlegen({ numbers: [{ ...OFFENER_KAUF.numbers[0], status: "failed" }] });
  await umgebung.ausfuehren("UPDATE number SET kauf_aufgegeben_at = now()");

  const antwort = await b.ausloesen();
  await b.abarbeiten();

  assert.deepEqual(antwort, { status: 400, error: "nummernkauf_aufgegeben" });
  assert.deepEqual(await umgebung.lesen(NUMMERN), [{ id: NUMMER_ID, status: "failed" }]);
  assert.equal(umgebung.telnyx.anfragen, 0);
});

test("Ist die Plattformgrenze durch Nummern erreicht, die Server B nicht kennt, antwortet er mit global_cap, vermerkt es am Mandanten und legt keine Nummer an", async (t) => {
  const umgebung = await aufbau(t, { maxNumbers: 1 });
  const b = await umgebung.server();
  await umgebung.anlegen({ numbers: [{ id: "num_fremd", tenantId: FREMDER_MANDANT, status: "active", e164: E164 }] }, FREMDER_MANDANT);

  const antwort = await b.ausloesen();
  await b.abarbeiten();

  assert.deepEqual(antwort, { status: 429, error: "global_cap" });
  assert.deepEqual(await umgebung.lesen(VERMERK), [{ grund: "global_cap", mit_zeitpunkt: true }]);
  assert.deepEqual(await umgebung.lesen(NUMMERN), []);
  assert.equal(umgebung.telnyx.anfragen, 0);
});

test("Laesst sich der Auftrag nicht anlegen, bleibt auch keine Nummer zurueck, und der naechste Anstoss kauft genau eine", async (t) => {
  const umgebung = await aufbau(t);
  const a = await umgebung.server();
  await umgebung.ausfuehren(`
    CREATE FUNCTION test_sperre() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
    CREATE TRIGGER test_sperre BEFORE INSERT ON provisioning_job FOR EACH ROW EXECUTE FUNCTION test_sperre();`);

  const gescheitert = await a.ausloesen();
  await a.abarbeiten();

  assert.deepEqual(gescheitert, { status: 503, error: "persist_error" });
  assert.deepEqual(await umgebung.lesen(NUMMERN), [], "eine Nummer ohne Auftrag wuerde nie gekauft");
  assert.equal(umgebung.telnyx.anfragen, 0);

  await umgebung.ausfuehren("DROP TRIGGER test_sperre ON provisioning_job");
  const gelungen = await a.ausloesen();
  await a.abarbeiten();
  assert.equal(gelungen.status, 200);
  await eineGekaufteNummer(umgebung, gelungen);
});

const LESEAUSFAELLE = [
  ["die Nummern", /^\s*SELECT[\s\S]*FROM (number|nummern_aller_mandanten)\b/],
  ["die Auftraege", /^\s*SELECT[\s\S]*FROM provisioning_job\b/],
  ["der Mandant", /^\s*SELECT[\s\S]*FROM tenant\b/],
  ["das Abo des Kunden", ABO_LESEN],
];

for (const [was, bei] of LESEAUSFAELLE) {
  test(`Sind ${was} nicht lesbar, antwortet der Anstoss mit persist_error, legt nichts an und fragt den Anbieter nichts`, async (t) => {
    const umgebung = await aufbau(t);
    const b = await umgebung.server();
    await umgebung.anlegen(OFFENER_KAUF);
    b.stoerung.bei = bei;

    const antwort = await b.ausloesen();
    await b.abarbeiten();

    assert.deepEqual(antwort, { status: 503, error: "persist_error" });
    assert.deepEqual(await umgebung.lesen(NUMMERN), [{ id: NUMMER_ID, status: "provisioning" }]);
    assert.equal(umgebung.telnyx.anfragen, 0);
  });
}

test("Loesen zwei Server gleichzeitig aus, gibt es eine Nummer, einen Auftrag und eine Bestellung", async (t) => {
  const umgebung = await aufbau(t);
  const a = await umgebung.server();
  const b = await umgebung.server();

  const antworten = await Promise.all([a.ausloesen(), b.ausloesen()]);
  await Promise.all([a.abarbeiten(), b.abarbeiten()]);

  const [neu, ...weitere] = antworten.filter(({ reason }) => reason === "queued");
  assert.deepEqual(weitere, [], JSON.stringify(antworten));
  await eineGekaufteNummer(umgebung, neu);
});

const KAUFANLAESSE = [
  ["der Anstoss", (server) => server.ausloesen()],
  ["der Stundenabgleich", (server) => server.stundenabgleich()],
];

for (const [anlass, starten] of KAUFANLAESSE) {
  test(`Hat Server A das Abo beendet und die Nummer freigegeben, kauft ${anlass} auf Server B keine neue Nummer`, async (t) => {
    const umgebung = await aufbau(t);
    await umgebung.ausfuehren("UPDATE tenant SET abo_zustand = 'aktiv'");
    await umgebung.anlegen({ numbers: [{ ...OFFENER_KAUF.numbers[0], status: "active", e164: E164 }] });
    const b = await umgebung.server();
    await umgebung.ausfuehren(`
      ${ABO_BEENDEN}
      UPDATE number SET status = 'released', e164 = NULL;`);

    await starten(b);
    await b.abarbeiten();

    assert.deepEqual(await umgebung.lesen(NUMMERN), [{ id: NUMMER_ID, status: "released" }], "fuer ein beendetes Abo entsteht keine neue Nummer");
    assert.equal(umgebung.telnyx.anfragen, 0);
  });
}

const FORTSETZUNGEN = [
  ["der Anstoss", (server) => server.ausloesen()],
  ["der stuendliche Abgleich offener Bestellungen", (server) => server.bestellungsabgleich()],
];

for (const [anlass, starten] of FORTSETZUNGEN) {
  test(`Endet das Abo, waehrend ein Kauf noch offen ist, setzt ${anlass} auf Server B diesen Kauf nicht fort`, async (t) => {
    const umgebung = await aufbau(t);
    await umgebung.ausfuehren("UPDATE tenant SET abo_zustand = 'aktiv'");
    const b = await umgebung.server();
    await umgebung.anlegen(OFFENER_KAUF);
    await umgebung.ausfuehren(ABO_BEENDEN);

    await starten(b);
    await b.abarbeiten();

    assert.deepEqual(umgebung.telnyx.bestellungen, [], "fuer ein beendetes Abo wird keine Nummer bestellt");
    assert.equal(umgebung.telnyx.anfragen, 0);
    assert.deepEqual(await umgebung.lesen(NUMMERN), [{ id: NUMMER_ID, status: "provisioning" }]);
  });
}

test("Der stuendliche Abgleich offener Bestellungen setzt den offenen Kauf eines aktiven Kunden fort", async (t) => {
  const umgebung = await aufbau(t);
  await umgebung.ausfuehren("UPDATE tenant SET abo_zustand = 'aktiv'");
  const b = await umgebung.server();
  await umgebung.anlegen(OFFENER_KAUF);

  await b.bestellungsabgleich();
  await b.abarbeiten();

  await eineGekaufteNummer(umgebung, { numberId: NUMMER_ID, jobId: AUFTRAG_ID });
});

test("Aendert der Kunde seinen Newsletter, waehrend der Anstoss sein beendetes Abo liest, wird trotzdem keine Nummer gekauft", async (t) => {
  const umgebung = await aufbau(t);
  await umgebung.ausfuehren("UPDATE tenant SET abo_zustand = 'aktiv'");
  const b = await umgebung.server();
  await umgebung.ausfuehren(ABO_BEENDEN);
  b.newsletterEmpfaengerWaehrendDesLesens();

  await b.ausloesen();
  await b.abarbeiten();

  const [{ empfaenger }] = await umgebung.lesen(`SELECT jsonb_array_length(newsletter_recipients) AS empfaenger FROM tenant WHERE id = '${MANDANT}'`);
  assert.equal(empfaenger, 1, "Testaufbau: die Aenderung lief waehrend des Lesens");
  assert.deepEqual(await umgebung.lesen(NUMMERN), [], "fuer ein beendetes Abo entsteht keine Nummer");
  assert.equal(umgebung.telnyx.anfragen, 0);
});

test("Kommt die Anmeldung an, waehrend der Anstoss die Nummer desselben Kunden anlegt, bleibt es bei einer Nummer", async (t) => {
  const umgebung = await aufbau(t);
  const a = await umgebung.server();
  const anmeldung = a.waehrendDerNummernanlage(a.anmelden);

  const angestossen = await a.ausloesen();
  assert.deepEqual(await anmeldung, { status: 409, error: "tenant_cap" });
  await a.abarbeiten();

  assert.equal(angestossen.status, 200);
  await eineGekaufteNummer(umgebung, angestossen);
});

test("Kommt der Anstoss an, waehrend die Anmeldung die Nummer desselben Kunden anlegt, bleibt es bei einer Nummer", async (t) => {
  const umgebung = await aufbau(t);
  const a = await umgebung.server();
  const anstoss = a.waehrendDerNummernanlage(a.ausloesen);

  const angemeldet = await a.anmelden();
  await anstoss;
  await a.abarbeiten();

  assert.equal(angemeldet.status, 200);
  await eineGekaufteNummer(umgebung, angemeldet);
});
