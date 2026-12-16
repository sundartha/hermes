import assert from "node:assert/strict";
import { test } from "node:test";

import { runNummerntausch } from "../../src/worker/nummerntausch.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { makePgTestStore, starteHermesAufPglite } from "../pg-helpers.js";
import { seedState } from "../helpers.js";

const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const ZIEL = "+4915112345678";
const EIGENE_NUMMER = "+4915799990011";
const PLATTFORM_NUMMER = "+13125550111";
const ALTE_NUMMER = "+4915799990001";
const MANDANT = "t_eigene_nummer";

const mandant = {
  id: MANDANT,
  status: "active",
  kycLevel: "card",
  ownerName: "Eve Example",
  country: "DE",
  ...kontingentSaat(),
};

const MELDUNG_EINFUEGEN_SQL = `INSERT INTO outage_alert (id, code, first_seen_at, last_seen_at, closed_at)
  VALUES ($1, $2, $3, $3, $4) RETURNING code`;
const OFFENE_MELDUNG_SQL = "SELECT code FROM outage_alert WHERE code = $1 AND closed_at IS NULL";

async function meldungEintragen(srv, { code, closedAt, lastSeenAt }) {
  const eingetragen = await srv.sql(MELDUNG_EINFUEGEN_SQL, [`otg_${code}`, code, lastSeenAt, closedAt]);
  assert.deepEqual(eingetragen.rows, [{ code }], `die offene Meldung ${code} steht in der Datenbank`);
  return srv.neustart();
}

async function offeneMeldungPruefen(srv, { code }) {
  const offen = await srv.sql(OFFENE_MELDUNG_SQL, [code]);
  assert.deepEqual(offen.rows, [{ code }], `die offene Meldung ${code} steht nach dem Neustart vor dem ersten Anruf in der Datenbank`);
}

const ohneSprache = (eintrag) => Object.fromEntries(Object.entries(eintrag).filter(([feld]) => feld !== "language"));

const NUMMERNSPRACHE_SQL = "UPDATE number SET language = $2 WHERE id = $1 RETURNING id";

async function nummernspracheEintragen(srv, { id, language }) {
  const { rows } = await srv.sql(NUMMERNSPRACHE_SQL, [id, language]);
  assert.equal(rows.length, 1, `Nummer ${id} traegt die Sprache ${language}`);
}

async function startMit(nummern, env = {}) {
  const stand = seedState({
    tenants: [mandant],
    numbers: nummern,
    profiles: { [MANDANT]: { maxCallsPerHour: 100 } },
  });
  stand.outageAlerts = [{ code: "drift:ownership_lost", closedAt: null, lastSeenAt: new Date().toISOString() }];
  const { outageAlerts: meldungen, ...saat } = { ...stand, numbers: stand.numbers.map(ohneSprache) };
  let srv = await starteHermesAufPglite({
    seed: saat,
    env: { ...vorspannMandantenUmgebung([MANDANT]), VOICE_TARIFF_DEFAULT_CENTS: "30", VOICE_TARIFF_DOMESTIC_CENTS: "30", ...env },
  });
  try {
    for (const eintrag of stand.numbers) await nummernspracheEintragen(srv, eintrag);
    for (const meldung of meldungen) {
      srv = await meldungEintragen(srv, meldung);
      await offeneMeldungPruefen(srv, meldung);
    }
    return srv;
  } catch (fehler) {
    await srv.stop();
    throw fehler;
  }
}

const nummer = (felder) => ({
  provider: "telnyx",
  providerAgentPhoneNumberId: "phnum_eigene_nummer",
  status: "active",
  providerNumberId: null,
  language: "de",
  ...felder,
});

async function anrufen(srv) {
  const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Tenant": MANDANT },
    body: JSON.stringify({ to: ZIEL, objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren." }),
  });
  return { status: res.status, body: await res.json() };
}

test("Absender: bei offener Plattform-Nummern-Meldung geht der Anruf mit der eigenen Nummer des Mandanten raus", async () => {
  const srv = await startMit([nummer({ id: "num_e1", tenantId: MANDANT, e164: EIGENE_NUMMER })], {
    OUTBOUND_ANI_GATE_ENABLED: "true",
    PLATFORM_ANI_E164: PLATTFORM_NUMMER,
  });
  try {
    const { status } = await anrufen(srv);
    assert.equal(status, HTTP_OK);
    const [anruf] = (await srv.leseSpeicher()).calls;
    assert.equal(anruf.from, EIGENE_NUMMER);
  } finally {
    await srv.stop();
  }
});

test("Absender: ohne eigene aktive Nummer bricht der Anruf mit 403 ab, auch wenn PLATFORM_ANI_E164 gesetzt ist", async () => {
  const srv = await startMit([], { PLATFORM_ANI_E164: PLATTFORM_NUMMER });
  try {
    const { status, body } = await anrufen(srv);
    assert.equal(status, HTTP_FORBIDDEN);
    assert.equal(body.reason, "keine_tenant_nummer");
    assert.deepEqual((await srv.leseSpeicher()).calls, []);
  } finally {
    await srv.stop();
  }
});

test("Start: PLATFORM_ANI_E164 wird nicht mehr gelesen, keine Warnung dazu im Log", async () => {
  const srv = await starteHermesAufPglite({ seed: seedState({}), env: { PLATFORM_ANI_E164: "015112345678" } });
  try {
    assert.doesNotMatch(srv.stdout, /PLATFORM_ANI_E164/);
  } finally {
    await srv.stop();
  }
});

test("Nummerntausch: eine Nummer, die dem alten PLATFORM_ANI_E164 gleicht, ist wie jede Mandanten-Nummer ein Kandidat", async () => {
  const { store } = await makePgTestStore();
  const state = store.load();
  state.tenants.push({ id: "t_tausch", status: "active" });
  state.numbers.push({
    id: "num_t_tausch",
    tenantId: "t_tausch",
    e164: ALTE_NUMMER,
    provider: "telnyx",
    status: "active",
    providerNumberId: "pnum_alt",
    country: "DE",
    language: "de",
    paymentIntentId: null,
  });
  const zeilen = [];
  const anbieter = {
    searchNumbers: async () => [{ e164: "+12025550100" }],
    orderNumber: async ({ e164 }) => ({ e164, providerNumberId: "pnum_neu" }),
    releaseNumber: async () => {},
  };
  await runNummerntausch({
    store,
    config: withConfigNamespaces({
      provisioningEnabled: true,
      maxNumbers: 50,
      maxNumbersPerTenant: 1,
      platformAniE164: ALTE_NUMMER,
      paymentEnabled: true,
    }),
    numberProvisioning: () => anbieter,
    sipRegistrar: { ensureRegistration: async ({ numberId }) => ({ phoneNumberId: `phnum_${numberId}`, angelegt: true }) },
    inboundTrunkSchreiber: null,
    logger: { log: (z) => zeilen.push(z), warn() {}, error() {} },
  });
  assert.ok(zeilen.some((z) => z.startsWith("[nummerntausch] tenant=t_tausch")));
});
