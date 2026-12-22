import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store.js";
import { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { starteSelfServiceApp } from "../gemeinsam/self-service-app.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";

const HTTP_OK = 200;
const FREMDER_KONTEXT = "t_fremd";
const BESTAETIGUNG_FRIST_MS = 2_000;
const STANDARD_ANRUFE_JE_STUNDE = 0;
const db = { aktuell: null };
const gemeinsam = { query: (text, werte) => db.aktuell.query(text, werte), exec: (sql) => db.aktuell.exec(sql) };
let laufendeNummer = 0;

function runnerFuer(vorQuery = () => {}) {
  const client = {
    query: async (text, params) => {
      await vorQuery(text);
      return gemeinsam.query(text, params);
    },
    exec: (sql) => gemeinsam.exec(sql),
  };
  return { withClient: (fn) => fn(client) };
}

function schreibreiheSperrbar(innerer) {
  let freigeben;
  let erreicht;
  const tor = new Promise((weiter) => (freigeben = weiter));
  const angekommen = new Promise((weiter) => (erreicht = weiter));
  const sperre = { an: false, freigeben, angekommen };
  const runner = {
    withClient: async (fn) => {
      if (sperre.an) {
        sperre.an = false;
        erreicht();
        await tor;
      }
      return innerer.withClient(fn);
    },
  };
  return { runner, sperre };
}

async function instanz(runner) {
  const speicher = makePgStoreMitSperre(runner);
  await speicher.init();
  await speicher.drainFlushes();
  return speicher;
}

const alsMandant = (tenantId) => gemeinsam.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function kontextDerVerbindung() {
  const { rows } = await gemeinsam.query(`SELECT current_setting('app.current_tenant', true) AS kontext`);
  return rows[0].kontext;
}

async function einstellungenZeile(tenantId) {
  await alsMandant(tenantId);
  return (await gemeinsam.query(`SELECT * FROM settings WHERE tenant_id = $1`, [tenantId])).rows[0];
}

async function profilZeile(tenantId) {
  const { rows } = await gemeinsam.query(`SELECT data FROM profile WHERE tenant_id = $1`, [tenantId]);
  return rows[0]?.data ?? null;
}

async function neuerKunde() {
  laufendeNummer += 1;
  const sub = `sub-direkt-${laufendeNummer}`;
  const tenant = `t_${sub}`;
  db.aktuell = await pgliteAlsRolleOhneSuperuser();
  await instanz(runnerFuer());
  await gemeinsam.query(`INSERT INTO tenant (id, status, idp_subject, country) VALUES ($1, 'active', $2, 'DE')`, [tenant, sub]);
  await alsMandant(tenant);
  await gemeinsam.query(
    `INSERT INTO settings (tenant_id, agent_name, greeting, allow_calendar, allow_booking, allow_summaries, allow_personal_data, allow_bank_data)
     VALUES ($1, 'Hermes', 'Guten Tag', false, false, true, false, false)`,
    [tenant],
  );
  return { tenant, sub };
}

async function zweiInstanzen() {
  const kunde = await neuerKunde();
  const a = await instanz(runnerFuer());
  const b = await instanz(runnerFuer());
  return { ...kunde, a, b };
}

function binnenFrist(versprechen, was) {
  const signal = AbortSignal.timeout(BESTAETIGUNG_FRIST_MS);
  const ablauf = new Promise((_, ablehnen) => {
    signal.addEventListener("abort", () => ablehnen(new Error(`${was}: nach ${BESTAETIGUNG_FRIST_MS} ms nicht bestätigt`)));
  });
  return Promise.race([Promise.resolve(versprechen), ablauf]);
}

async function portal(store, runner, { tenant, sub }) {
  return starteSelfServiceApp({
    store,
    runner,
    secret: WEB_SITZUNGS_GEHEIMNIS,
    sub,
    tenantId: tenant,
    email: `${sub}@kunde.de`,
    aktiv: true,
    audit: () => {},
    config: withConfigNamespaces({ paymentEnabled: false, publicUrl: "https://agent.test" }),
    billing: {},
    provision: async () => {},
  });
}

async function mitHaengenderSchreibreihe(arbeit) {
  const kunde = await neuerKunde();
  const { runner, sperre } = schreibreiheSperrbar(runnerFuer());
  const a = await instanz(runner);
  sperre.an = true;
  const haengt = a.save();
  await sperre.angekommen;
  try {
    return await arbeit({ ...kunde, a, runner });
  } finally {
    sperre.freigeben();
    await haengt;
    await a.drainFlushes();
  }
}

test("Kriterium 1: setzt A über die Fassade ein Profil, liefert B beim nächsten Lesen ohne Neustart das Profil von A", async () => {
  const { a, b, tenant } = await zweiInstanzen();
  const bereicheB = speicherBereiche(b);
  assert.equal((await bereicheB.einstellungen.resolveProfile(tenant)).allowConsult, false, "Ausgang: Standardprofil");

  await speicherBereiche(a).einstellungen.setProfile(tenant, { maxCallsPerHour: 3, allowConsult: true });

  const profil = await bereicheB.einstellungen.resolveProfile(tenant);
  assert.equal(profil.maxCallsPerHour, 3);
  assert.equal(profil.allowConsult, true);
});

test("Kriterium 1: löscht A das Profil, liefert B beim nächsten Lesen wieder das Standardprofil", async () => {
  const { a, b, tenant } = await zweiInstanzen();
  const bereicheB = speicherBereiche(b);
  await speicherBereiche(a).einstellungen.setProfile(tenant, { maxCallsPerHour: 3, allowConsult: true });
  assert.equal((await bereicheB.einstellungen.resolveProfile(tenant)).allowConsult, true, "B sah das Profil");

  assert.equal(await a.deleteProfile(tenant), true);

  const profil = await bereicheB.einstellungen.resolveProfile(tenant);
  assert.equal(profil.allowConsult, false);
  assert.equal(profil.maxCallsPerHour, STANDARD_ANRUFE_JE_STUNDE);
});

test("Kriterium 4 (Schutz): A setzt den Agentennamen, B zugleich allowSummaries = false, beide stehen danach in settings", async () => {
  const { a, b, tenant } = await zweiInstanzen();

  await Promise.all([
    a.updateSettings(tenant, { agentName: "Iris" }),
    b.updateSettings(tenant, { allowSummaries: false }),
  ]);
  await a.drainFlushes();
  await b.drainFlushes();

  const zeile = await einstellungenZeile(tenant);
  assert.equal(zeile.agent_name, "Iris");
  assert.equal(zeile.allow_summaries, false);
});

test("Kriterium 4 (Schutz): A setzt im Profil maxCallsPerHour, B zugleich allowConsult, beide stehen danach in profile.data", async () => {
  const { a, b, tenant } = await zweiInstanzen();

  await Promise.all([a.setProfile(tenant, { maxCallsPerHour: 3 }), b.setProfile(tenant, { allowConsult: true })]);
  await a.drainFlushes();
  await b.drainFlushes();

  assert.deepEqual(await profilZeile(tenant), { maxCallsPerHour: 3, allowConsult: true });
});

test("Kriterium 5a: hängt die gemeinsame Schreibreihe, sind Einstellungen und Profil bei der Rückkehr trotzdem in der Datenbank", async () => {
  await mitHaengenderSchreibreihe(async ({ a, tenant }) => {
    await binnenFrist(a.updateSettings(tenant, { agentName: "Iris" }), "updateSettings");
    await binnenFrist(a.setProfile(tenant, { allowConsult: true }), "setProfile");

    assert.equal((await einstellungenZeile(tenant)).agent_name, "Iris", "Einstellung ist bestätigt");
    assert.deepEqual(await profilZeile(tenant), { allowConsult: true }, "Profil ist bestätigt");
    const profil = await binnenFrist(speicherBereiche(a).einstellungen.resolveProfile(tenant), "resolveProfile");
    assert.equal(profil.allowConsult, true);

    assert.equal(await binnenFrist(a.deleteProfile(tenant), "deleteProfile"), true);
    assert.equal(await profilZeile(tenant), null, "Löschen ist bestätigt");
  });
});

test("Kriterium 5a: hängt die gemeinsame Schreibreihe, speichert das Portal Einstellungen und zeigt sie sofort an", async () => {
  await mitHaengenderSchreibreihe(async ({ a, runner, tenant, sub }) => {
    const app = await portal(a, runner, { tenant, sub });
    try {
      const gesendet = await abrufMitFrist(`${app.base}/api/self-service/settings`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: app.cookie },
        body: JSON.stringify({ agentName: "Iris" }),
      });
      assert.equal(gesendet.status, HTTP_OK);
      assert.equal((await gesendet.json()).agentName, "Iris");

      const zustand = await abrufMitFrist(`${app.base}/api/self-service/state`, { headers: { Cookie: app.cookie } });
      assert.equal(zustand.status, HTTP_OK);
      assert.equal((await zustand.json()).settings.agentName, "Iris");
    } finally {
      await app.close();
    }
    assert.equal((await einstellungenZeile(tenant)).agent_name, "Iris");
  });
});

test("Kriterium 5b: ändert jemand das Profil direkt per SQL, liefert dieselbe Instanz beim nächsten Lesen das neue Profil", async () => {
  const { a, tenant } = await zweiInstanzen();
  const bereiche = speicherBereiche(a);
  assert.equal((await bereiche.einstellungen.resolveProfile(tenant)).allowConsult, false);

  await gemeinsam.query(`INSERT INTO profile (tenant_id, data) VALUES ($1, $2)`, [
    tenant,
    JSON.stringify({ allowConsult: true, maxCallsPerHour: 4 }),
  ]);
  const gesetzt = await bereiche.einstellungen.resolveProfile(tenant);
  assert.equal(gesetzt.allowConsult, true);
  assert.equal(gesetzt.maxCallsPerHour, 4);

  await gemeinsam.query(`DELETE FROM profile WHERE tenant_id = $1`, [tenant]);
  assert.equal((await bereiche.einstellungen.resolveProfile(tenant)).allowConsult, false);
});

const SCHREIBWEGE = [
  {
    name: "Einstellungen",
    schreiben: (speicher, tenant) => speicher.updateSettings(tenant, { agentName: "Iris" }),
    pruefen: async (tenant) => assert.equal((await einstellungenZeile(tenant)).agent_name, "Iris"),
  },
  {
    name: "Profil",
    schreiben: (speicher, tenant) => speicher.setProfile(tenant, { allowConsult: true }),
    pruefen: async (tenant) => assert.deepEqual(await profilZeile(tenant), { allowConsult: true }),
  },
  {
    name: "Profil löschen",
    vorher: (speicher, tenant) => speicher.setProfile(tenant, { allowConsult: true }),
    schreiben: (speicher, tenant) => speicher.deleteProfile(tenant),
    pruefen: async (tenant) => assert.equal(await profilZeile(tenant), null),
  },
];

for (const { name, vorher, schreiben, pruefen } of SCHREIBWEGE) {
  test(`Kriterium 7: das Schreiben von ${name} ist bei der Rückkehr bestätigt und lässt den Kontext der Verbindung unverändert`, async () => {
    const { a, tenant } = await zweiInstanzen();
    await vorher?.(a, tenant);
    await a.drainFlushes();
    await alsMandant(FREMDER_KONTEXT);

    await schreiben(a, tenant);

    assert.equal(await kontextDerVerbindung(), FREMDER_KONTEXT);
    await pruefen(tenant);
  });
}

test("Kriterium 7: das Lesen des Profils über die Fassade lässt den Kontext der Verbindung unverändert", async () => {
  const { a, tenant } = await zweiInstanzen();
  await gemeinsam.query(`INSERT INTO profile (tenant_id, data) VALUES ($1, $2)`, [tenant, JSON.stringify({ allowConsult: true })]);
  await alsMandant(FREMDER_KONTEXT);

  const profil = await speicherBereiche(a).einstellungen.resolveProfile(tenant);

  assert.equal(profil.allowConsult, true);
  assert.equal(await kontextDerVerbindung(), FREMDER_KONTEXT);
});
