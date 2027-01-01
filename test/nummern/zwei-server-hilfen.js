import assert from "node:assert/strict";

import { makeMetering, runStuendlicherAbgleich } from "../../src/billing/eingang.ts";
import { config as basisKonfiguration } from "../../src/config.ts";
import { createQueue, handleProvisionJob, makeProvisioningOrchestrator, resolveProvisionRetry, runNummernAbgleich } from "../../src/nummern/eingang.ts";
import { makeOnboardRoutes } from "../../src/kundenkonto/eingang.ts";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { fakeBilling, makeConfigOverrides } from "../helpers.js";
import { abgleichMitAbos, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";
import { BESTELLSTATUS } from "../helpers/telnyx-bestellungen.js";
import { operatorAuthPassThrough, startRouterApp } from "../operator-route-app.js";
import { legeNummernAn, makePgStoreMitSperre, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { mandantZuAnmeldungIn } from "../helpers/mandant-zu-anmeldung.js";

const { withConfigOverrides } = makeConfigOverrides(basisKonfiguration);
export const MANDANT = "t_ausloesen";
export const FREMDER_MANDANT = "t_ausloesen_fremd";
export const NUMMER_ID = "num_ausloesen";
export const AUFTRAG_ID = `job_${NUMMER_ID}`;
export const E164 = "+12025550167";
export const NUMMERN = "SELECT id, status FROM number";
export const AUFTRAEGE = "SELECT id, number_id FROM provisioning_job";
export const ABO_LESEN = /^\s*SELECT[\s\S]*\babo_zustand\b[\s\S]*FROM tenant\b/;
const KUNDENDATEN_LESEN = /^\s*SELECT\b[\s\S]*\bowner_name\b[\s\S]*\bFROM tenant\b/;
const LIEST_KUNDEN = /^\s*(?:SELECT|WITH)\b[\s\S]*\b(?:FROM|JOIN)\s+tenant\b/i;
const NUMMER_ANLEGEN = /^\s*INSERT INTO number\b/;
const ANGEHALTENE_SCHREIBWEGE = [
  ["vorNummernanlage", NUMMER_ANLEGEN],
  ["vorKaufanspruch", /^\s*UPDATE number\b[\s\S]*\bkauf_anspruch_bis = now\(\) \+/],
];
const BEOBACHTETE_LESEWEGE = [
  ["beimLesenDesAbos", ABO_LESEN],
  ["beimLesenDerKundendaten", KUNDENDATEN_LESEN],
];
export const ABO_BEENDEN = "UPDATE tenant SET abo_zustand = 'beendet', status = 'suspended', suspended_at = now(), stand = stand + 1;";
export const OFFENER_KAUF = {
  numbers: [{ id: NUMMER_ID, tenantId: MANDANT, status: "provisioning", country: "US" }],
  provisioningJobs: [{ id: AUFTRAG_ID, tenantId: MANDANT, numberId: NUMMER_ID }],
};

export const AUFTRAG_SPERREN = `
  CREATE FUNCTION test_sperre() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
  CREATE TRIGGER test_sperre BEFORE INSERT ON provisioning_job FOR EACH ROW EXECUTE FUNCTION test_sperre();`;
export const AUFTRAG_FREIGEBEN = "DROP TRIGGER test_sperre ON provisioning_job";

const konfiguration = ({ provisioningEnabled }) =>
  withConfigNamespaces({
    ...OHNE_EL_ZUGANG,
    paymentEnabled: false,
    provisioningEnabled,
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
  const stand = { anfragen: 0, bestellungen: [], beiTelnyx: [], angebote: [{ e164: E164 }], lehntAb: [], beiSuche: async () => {}, nachAnnahme: async () => {} };
  stand.provisioner = {
    searchNumbers: async () => {
      stand.anfragen += 1;
      await stand.beiSuche();
      return stand.angebote;
    },
    bestellungenZurReferenz: async (referenz) => {
      stand.anfragen += 1;
      return stand.beiTelnyx.filter(({ customerReference }) => customerReference === referenz);
    },
    orderNumber: async ({ e164, customerReference }) => {
      stand.anfragen += 1;
      stand.bestellungen.push(customerReference);
      if (stand.lehntAb.includes(e164)) {
        stand.beiTelnyx.push({ customerReference, status: BESTELLSTATUS.GESCHEITERT, e164 });
        throw new Error("Anbieter lehnt ab");
      }
      stand.beiTelnyx.push({ customerReference, status: BESTELLSTATUS.ERFOLG, e164, providerNumberId: "pn_ausloesen" });
      await stand.nachAnnahme();
      return { e164, providerNumberId: "pn_ausloesen" };
    },
  };
  return stand;
}

function elevenlabs() {
  const stand = { registrierungen: [], leitungen: [], beiRegistrierung: async () => {}, beiLeitung: async () => {} };
  stand.sipRegistrar = {
    ensureRegistration: async () => {
      const [vorhanden] = stand.registrierungen;
      if (vorhanden) return { phoneNumberId: vorhanden, angelegt: false };
      await stand.beiRegistrierung();
      const phoneNumberId = `phnum_${stand.registrierungen.length + 1}`;
      stand.registrierungen.push(phoneNumberId);
      return { phoneNumberId, angelegt: true };
    },
  };
  stand.inboundTrunkSchreiber = {
    zugangFp: "fp_zwei_server",
    ensureInboundTrunk: async ({ providerAgentPhoneNumberId }) => {
      stand.leitungen.push(providerAgentPhoneNumberId);
      await stand.beiLeitung();
      return "belegt";
    },
  };
  return stand;
}

const kaufMitElevenlabs = ({ sipRegistrar, inboundTrunkSchreiber }) => (nummernkauf, auftrag, deps) =>
  handleProvisionJob(nummernkauf, auftrag, { ...deps, sipRegistrar, inboundTrunkSchreiber });

function warteschlange(stoerung) {
  const queue = withConfigOverrides({ queueBackend: "memory" }, () => createQueue());
  const enqueue = async (...auftrag) => {
    if (stoerung.warteschlange) throw new Error("Warteschlange antwortet nicht");
    return queue.enqueue(...auftrag);
  };
  const gescheitert = [];
  const drain = (handler, ...rest) =>
    queue.drain(async (auftrag) => {
      try {
        return await handler(auftrag);
      } catch (fehler) {
        gescheitert.push(auftrag);
        throw fehler;
      }
    }, ...rest);
  const stelleGescheiterteErneutZu = () => Promise.all(gescheitert.splice(0).map((auftrag) => enqueue(auftrag)));
  const gescheiterte = () => gescheitert.length;
  return { ...queue, enqueue, drain, stelleGescheiterteErneutZu, gescheiterte };
}

const ohneMiete = () => ({
  recordNumberMonthMeter: () => {},
  recordDueNumberMonthMeters: async () => ({ faellig: 0, gebucht: 0, ohnePreis: 0, fehler: 0 }),
});

const abgleiche = (store, orchestrator) => ({
  bezahltesAboAbgleichen: () =>
    abgleichMitAbos({ tenant: MANDANT, store, abos: [stripeAbo({ id: "sub_ausloesen" })], provision: orchestrator.triggerTenantProvisioning }),
  stundenabgleich: () =>
    runNummernAbgleich({
      store,
      provision: orchestrator.triggerTenantProvisioning,
      numberProvisioner: null,
      auditStore: { record: async () => {} },
      eigeneVerbindung: () => null,
    }),
  bestellungsabgleich: () =>
    runStuendlicherAbgleich({
      mandantFuerStripeKunde: (kunde) => store.findTenantByCustomer(kunde),
      store,
      provision: orchestrator.triggerTenantProvisioning,
      billing: { listEvents: async () => [] },
      abgleichDeps: {},
    }),
});

function abfrageMitEingriffen(db) {
  const stoerung = { bei: null, warteschlange: false };
  const eingriff = { vorNummernanlage: null, nachNummernanlage: null, beiAnkunft: null, beimLesenDesAbos: null, beimLesenDerKundendaten: null, vorKaufanspruch: null };
  const einmalEingreifen = (wege, text) => {
    const weg = wege.find(([name, muster]) => eingriff[name] && muster.test(text));
    if (!weg) return undefined;
    const [name] = weg;
    const eingreifen = eingriff[name];
    eingriff[name] = null;
    return eingreifen();
  };
  const query = async (text, werte) => {
    await einmalEingreifen(ANGEHALTENE_SCHREIBWEGE, text);
    einmalEingreifen(BEOBACHTETE_LESEWEGE, text);
    if (stoerung.bei?.test(text)) throw new Error("Datenbank antwortet nicht");
    const ergebnis = await db.query(text, werte);
    if (NUMMER_ANLEGEN.test(text)) eingriff.nachNummernanlage?.();
    return ergebnis;
  };
  return { stoerung, eingriff, query };
}

function kundenLesungenBeobachten(db) {
  let abfragen = 0;
  let kunden = new Set();
  const query = async (text, werte) => {
    const ergebnis = await db.query(text, werte);
    if (!LIEST_KUNDEN.test(text)) return ergebnis;
    abfragen += 1;
    for (const { id } of ergebnis.rows) if (id) kunden.add(id);
    return ergebnis;
  };
  const kundenLesungenWaehrend = async (arbeit) => {
    abfragen = 0;
    kunden = new Set();
    await arbeit();
    return { abfragen, gelieferteKunden: [...kunden].toSorted() };
  };
  return { query, kundenLesungenWaehrend };
}

function nummernanlageAnhalten(eingriff) {
  const { promise: erreicht, resolve: melden } = Promise.withResolvers();
  const { promise: frei, resolve: weiter } = Promise.withResolvers();
  const { promise: geschrieben, resolve: schreibenMelden } = Promise.withResolvers();
  Object.assign(eingriff, {
    vorNummernanlage: () => {
      melden();
      return frei;
    },
    nachNummernanlage: schreibenMelden,
  });
  return { erreicht, weiter, geschrieben };
}

export async function aufbau(t, { provisioningEnabled = true, mitMiete = false, mitElevenlabs = false } = {}) {
  for (const art of ["log", "warn", "error"]) t.mock.method(console, art, () => {});
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const allein = nacheinander();
  const imMandanten = (tenantId, arbeit) =>
    allein(async () => {
      await db.query("SELECT set_config('app.current_tenant', $1, false)", [tenantId]);
      return arbeit();
    });
  const runner = { withClient: (arbeit) => allein(() => arbeit(db)) };
  await makePgStoreMitSperre(runner).init();
  await imMandanten(MANDANT, () => db.query("INSERT INTO tenant (id, status, kyc_level, country) VALUES ($1, 'active', 'card', 'US')", [MANDANT]));
  const telnyx = anbieter();
  const el = elevenlabs();

  async function server() {
    const beobachtet = kundenLesungenBeobachten(db);
    const { stoerung, eingriff, query } = abfrageMitEingriffen(beobachtet);
    const store = makePgStoreMitSperre({ withClient: (arbeit) => allein(() => arbeit({ query, exec: (sql) => db.exec(sql) })) });
    await store.init();
    const config = konfiguration({ provisioningEnabled });
    const queue = warteschlange(stoerung);
    const orchestrator = makeProvisioningOrchestrator({
      store,
      config,
      queue,
      billing: fakeBilling(),
      metering: mitMiete ? makeMetering({ store }) : ohneMiete(),
      numberProvisioning: () => telnyx.provisioner,
      handleProvisionJob: mitElevenlabs ? kaufMitElevenlabs(el) : handleProvisionJob,
      resolveProvisionRetry,
      audit: () => {},
    });
    const meldeAnkunft = (_req, _res, next) => {
      eingriff.beiAnkunft?.();
      next();
    };
    const operatorAuth = { ...operatorAuthPassThrough(), adminMw: meldeAnkunft };
    const app = await startRouterApp(makeOnboardRoutes({ store, mandantZuAnmeldung: mandantZuAnmeldungIn(store), config, audit: () => {}, provisioning: orchestrator, operatorAuth }));
    t.after(app.close);
    const senden = async (pfad, angaben = {}) => {
      const antwort = await abrufMitFrist(`${app.base}${pfad}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId: MANDANT, ...angaben }),
      });
      return { ...(await antwort.json()), status: antwort.status };
    };
    const ausloesen = () => senden("/api/onboard/retry");
    const anmelden = (angaben) => senden("/api/onboard", angaben);
    const waehrendDerNummernanlage = (anfrage) =>
      new Promise((fertig, gescheitert) => {
        eingriff.vorNummernanlage = async () => {
          const angekommen = new Promise((weiter) => (eingriff.beiAnkunft = weiter));
          anfrage().then(fertig, gescheitert);
          await angekommen;
          await new Promise((weiter) => setImmediate(weiter));
        };
      });
    const kaufvermerkWaehrendDesLesens = (grund) => {
      eingriff.beimLesenDesAbos = () =>
        imMandanten(MANDANT, () => db.query("UPDATE tenant SET number_provision_skip_reason = $2, number_provision_skip_at = now() WHERE id = $1", [MANDANT, grund]));
    };
    const beimLesenDerKundendaten = (arbeit) => (eingriff.beimLesenDerKundendaten = arbeit);
    const nummerVerschwindetVorDemKaufanspruch = () => {
      eingriff.vorKaufanspruch = async () => {
        await db.query("DELETE FROM provisioning_job WHERE tenant_id = $1", [MANDANT]);
        await db.query("DELETE FROM number WHERE tenant_id = $1", [MANDANT]);
      };
    };
    const nummern = async () => (await store.nummernbildVon(MANDANT)).numbers;
    const auftraege = async (tenantId = MANDANT) => (await store.nummernbildVon(tenantId)).provisioningJobs.map(({ id, status }) => ({ id, status }));
    const offeneAuftraegeAbgleichen = () => orchestrator.reconcileOrphanedProvisioning();
    const abarbeiten = async () => {
      await new Promise((weiter) => setImmediate(weiter));
      await orchestrator.runProvisioningDrainExclusive();
      await orchestrator.runProvisioningDrainExclusive();
      await store.schreibvorgaengeAbwarten();
    };
    const weiterlaufen = async () => {
      await queue.stelleGescheiterteErneutZu();
      await abarbeiten();
    };
    const monatslauf = async () => {
      await orchestrator.settleDueNumberMonthMeters();
      await store.schreibvorgaengeAbwarten();
    };
    return { store, weiterlaufen, monatslauf, stoerung, ausloesen, anmelden, waehrendDerNummernanlage, ...abgleiche(store, orchestrator), kaufvermerkWaehrendDesLesens, beimLesenDerKundendaten, nummernanlageAnhalten: () => nummernanlageAnhalten(eingriff), nummerVerschwindetVorDemKaufanspruch, nummern, auftraege, offeneAuftraegeAbgleichen, kundenLesungenWaehrend: beobachtet.kundenLesungenWaehrend, abarbeiten, gescheiterteAuftraege: queue.gescheiterte };
  }

  return {
    telnyx,
    el,
    runner,
    server,
    stoere: (stoerung) => stoereDatenbank(t, (text) => runner.withClient((verbindung) => verbindung.query(text)), stoerung),
    ausfuehren: (sql, tenantId = MANDANT) => imMandanten(tenantId, () => db.exec(sql)),
    lesen: async (sql, tenantId = MANDANT) => (await imMandanten(tenantId, () => db.query(sql))).rows.map((zeile) => ({ ...zeile })),
    anlegen: (bestand, tenantId = MANDANT) => imMandanten(tenantId, () => legeNummernAn(db, bestand)),
  };
}

export async function eineGekaufteNummer({ lesen, telnyx }, antwort) {
  assert.deepEqual(await lesen(NUMMERN), [{ id: antwort.numberId, status: "active" }]);
  assert.deepEqual(await lesen(AUFTRAEGE), [{ id: antwort.jobId, number_id: antwort.numberId }]);
  assert.deepEqual(telnyx.bestellungen, [`hermes-${antwort.numberId}`], "genau eine Bestellung mit der Referenz der Nummer");
}

export const LESEAUSFAELLE = [
  ["die Nummern", { tabelle: "number", bei: "lesen" }],
  ["die Auftraege", { tabelle: "provisioning_job", bei: "lesen" }],
  ["die Daten des Kunden", { tabelle: "tenant", bei: "lesen" }],
];
