import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesImTestprozess, LOGIN_SUB } from "../abrechnung/server-mit-testdatenbank.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";

const HTTP_OK = 200;
const MONATSMIETE_CENTS = 120;
const JSON_KOPF = { "content-type": "application/json" };
const MANDANT_GEBUCHT = "t_absender_gebucht";
const MANDANT_UNGEBUCHT = "t_absender_ungebucht";
const ALTE_NUMMERN = { [MANDANT_GEBUCHT]: "+4915799990011", [MANDANT_UNGEBUCHT]: "+4915799990012" };
const ERSATZ_NUMMERN = ["+12025550141", "+12025550142", "+12025550143"];
const MONATSBELEG = "number_month";

process.env.OUTAGE_ALERT_WINDOW_MS = "0";
const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "" });
const { config } = await import("../../src/config.ts");
const store = await import("../../src/store/eingang.ts").then(oeffneSpeicherAn);
const { legeMandantAn, legeNummernAn } = await import("../pg-helpers.js");
const { runNummerntausch } = await import("../../src/nummern/eingang.ts");

const hermes = laufendesHermes();
const { sessionCookie } = await hermes.anmelden();
const BETREIBER = await hermes.betreiberDarfAnrufen();

function deutscheNummer(tenantId) {
  return {
    id: `num_${tenantId}`,
    tenantId,
    e164: ALTE_NUMMERN[tenantId],
    provider: "telnyx",
    status: "active",
    providerNumberId: `pnum_${tenantId}`,
    country: "DE",
    monthlyCostCents: MONATSMIETE_CENTS,
  };
}

function imMandanten(tenantId, arbeit) {
  return hermes.db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
    return arbeit(tx);
  });
}

const NUMMER_AENDERN_SQL = `UPDATE number SET provider_number_id = COALESCE($2, provider_number_id), country = COALESCE($3, country),
  monthly_cost_cents = COALESCE($4, monthly_cost_cents), status = COALESCE($5, status) WHERE id = $1`;

function nummerAendern({ id, tenantId }, { providerNumberId = null, country = null, monthlyCostCents = null, status = null }) {
  return imMandanten(tenantId, (tx) =>
    tx.query(NUMMER_AENDERN_SQL, [id, providerNumberId, country, monthlyCostCents, status]),
  );
}

async function mandantenMitDeutscherNummer() {
  const [betreiberNummer] = await nummernVon(BETREIBER);
  await nummerAendern(betreiberNummer, { providerNumberId: "pnum_betreiber", country: "DE", monthlyCostCents: MONATSMIETE_CENTS });
  for (const tenantId of Object.keys(ALTE_NUMMERN))
    await legeMandantAn(hermes.db, tenantId, { status: "active", kycLevel: "card", ownerName: "Tausch Tester" });
  for (const tenantId of Object.keys(ALTE_NUMMERN))
    await imMandanten(tenantId, (tx) => legeNummernAn(tx, { numbers: [deutscheNummer(tenantId)] }));
}

function anbieterAttrappe() {
  const frei = [...ERSATZ_NUMMERN];
  return {
    searchNumbers: async () => [{ e164: frei.shift() }],
    bestellungenZurReferenz: async () => [],
    orderNumber: async ({ e164 }) => ({ e164, providerNumberId: `pnum_neu_${e164}` }),
  };
}

const registrierung = {
  async ensureRegistration({ numberId }) {
    return { phoneNumberId: `phnum_${numberId}` };
  },
};

async function nummernVon(tenantId) {
  return (await store.nummernbildVon(tenantId)).numbers;
}

async function paarVon(tenantId) {
  const [alt, ersatz] = await nummernVon(tenantId);
  return { alt, ersatz };
}

async function tauschen() {
  await mandantenMitDeutscherNummer();
  Object.assign(config.provisioning, {
    provisioningEnabled: true,
    maxNumbersPerTenant: 1,
  });
  await runNummerntausch({
    store,
    config,
    numberProvisioning: anbieterAttrappe,
    sipRegistrar: registrierung,
    inboundTrunkSchreiber: null,
    logger: { log() {}, warn() {}, error() {} },
  });
  for (const tenantId of [BETREIBER, ...Object.keys(ALTE_NUMMERN)])
    await nummerAendern((await paarVon(tenantId)).ersatz, { monthlyCostCents: MONATSMIETE_CENTS });
}

await tauschen();

async function aktiveNummerImDashboard() {
  const antwort = await hermes.anfrage("/api/state", { headers: { "x-internal-identity": LOGIN_SUB } });
  assert.equal(antwort.status, HTTP_OK);
  return (await antwort.json()).agent.number;
}

async function monatsabrechnungAnstossen(tenantId) {
  await hermes.db.query(
    "UPDATE tenant SET status = 'active' WHERE id IN (SELECT tenant_id FROM account WHERE sub = $1)",
    [LOGIN_SUB],
  );
  return hermes.anfrage("/api/onboard/retry", {
    method: "POST",
    headers: { ...JSON_KOPF, cookie: sessionCookie },
    body: JSON.stringify({ tenantId }),
  });
}

const MONATSBELEGE_SQL = "SELECT number_id FROM usage_event WHERE kind = $1 AND tenant_id = $2 ORDER BY id";
async function monatsbelegeVon(tenantId) {
  return hermes.db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
    const { rows } = await tx.query(MONATSBELEGE_SQL, [MONATSBELEG, tenantId]);
    return rows.map((zeile) => ({ numberId: zeile.number_id }));
  });
}

test("Kriterium 7: ist die alte Nummer im Monat schon gebucht, bucht die Monatsabrechnung fuer die Ersatznummer keinen Beleg", async () => {
  const { alt } = await paarVon(MANDANT_GEBUCHT);
  await store.recordUsageEventBestaetigt({
    tenantId: MANDANT_GEBUCHT,
    numberId: alt.id,
    kind: MONATSBELEG,
    quantity: 1,
    costCents: MONATSMIETE_CENTS,
    occurredAt: new Date().toISOString(),
  });

  await monatsabrechnungAnstossen(MANDANT_GEBUCHT);

  assert.deepEqual((await monatsbelegeVon(MANDANT_GEBUCHT)).map((ereignis) => ereignis.numberId), [alt.id]);
});

test("Kriterium 7: wechselt der Monat bei zwei aktiven Nummern, entsteht genau ein Beleg je Mandant", async () => {
  assert.equal((await monatsbelegeVon(MANDANT_UNGEBUCHT)).length, 0);

  await monatsabrechnungAnstossen(MANDANT_UNGEBUCHT);
  await monatsabrechnungAnstossen(MANDANT_UNGEBUCHT);

  assert.equal((await monatsbelegeVon(MANDANT_UNGEBUCHT)).length, 1);
});

test("Kriterium 6: Ist die Ersatznummer nicht aktiv, zeigt das Dashboard weiter die alte Nummer", async (t) => {
  const { alt, ersatz } = await paarVon(BETREIBER);
  t.after(() => nummerAendern(ersatz, { status: "active" }));
  await nummerAendern(ersatz, { status: "failed" });

  assert.equal(await aktiveNummerImDashboard(), alt.e164);
});
