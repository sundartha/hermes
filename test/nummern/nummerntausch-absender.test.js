import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesMitPglite, vorspannBelegFelder, LOGIN_SUB } from "../abrechnung/server-mit-testdatenbank.js";

const HTTP_OK = 200;
const HTTP_BAD_GATEWAY = 502;
const NUMMERN_OBERGRENZE = 100;
const MONATSMIETE_CENTS = 120;
const ZIEL = "+4917312345679";
const JSON_KOPF = { "content-type": "application/json" };
const MANDANT_GEBUCHT = "t_absender_gebucht";
const MANDANT_UNGEBUCHT = "t_absender_ungebucht";
const ALTE_NUMMERN = { [MANDANT_GEBUCHT]: "+4915799990011", [MANDANT_UNGEBUCHT]: "+4915799990012" };
const ERSATZ_NUMMERN = ["+12025550141", "+12025550142", "+12025550143"];
const MONATSBELEG = "number_month";

process.env.OUTAGE_ALERT_WINDOW_MS = "0";
const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "", vorspannWahlAbgelehnt: true, anrufwegWaermen: true });
const { config } = await import("../../src/config.ts");
const store = await import("../../src/store.js");
const { legeNummernAn } = await import("../pg-helpers.js");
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
    paymentIntentId: null,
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
  monthly_cost_cents = COALESCE($4, monthly_cost_cents), el_inbound_trunk_belegt_at = COALESCE($5, el_inbound_trunk_belegt_at),
  el_inbound_trunk_zugang_fp = COALESCE($6, el_inbound_trunk_zugang_fp), status = COALESCE($7, status) WHERE id = $1`;

function nummerAendern({ id, tenantId }, { providerNumberId = null, country = null, monthlyCostCents = null, elInboundTrunkBelegtAt = null, elInboundTrunkZugangFp = null, status = null }) {
  return imMandanten(tenantId, (tx) =>
    tx.query(NUMMER_AENDERN_SQL, [id, providerNumberId, country, monthlyCostCents, elInboundTrunkBelegtAt, elInboundTrunkZugangFp, status]),
  );
}

async function mandantenMitDeutscherNummer() {
  const [betreiberNummer] = await nummernVon(BETREIBER);
  await nummerAendern(betreiberNummer, { providerNumberId: "pnum_betreiber", country: "DE", monthlyCostCents: MONATSMIETE_CENTS });
  const state = store.load();
  for (const tenantId of Object.keys(ALTE_NUMMERN))
    state.tenants.push({ id: tenantId, status: "active", kycLevel: "card", ownerName: "Tausch Tester" });
  store.save();
  await store.drainFlushes();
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
    maxNumbers: NUMMERN_OBERGRENZE,
    maxNumbersPerTenant: 1,
  });
  const ergebnisse = await runNummerntausch({
    store,
    config,
    numberProvisioning: anbieterAttrappe,
    sipRegistrar: registrierung,
    inboundTrunkSchreiber: null,
    logger: { log() {}, warn() {}, error() {} },
  });
  for (const tenantId of [BETREIBER, ...Object.keys(ALTE_NUMMERN)])
    await nummerAendern((await paarVon(tenantId)).ersatz, { monthlyCostCents: MONATSMIETE_CENTS, ...vorspannBelegFelder() });
  return ergebnisse;
}

const tauschErgebnisse = await tauschen();

function anrufen(ziel = ZIEL) {
  return hermes.anfrage("/api/calls", {
    method: "POST",
    headers: { ...JSON_KOPF, "x-internal-identity": LOGIN_SUB },
    body: JSON.stringify({ to: ziel, objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren." }),
  });
}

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

test("Kriterium 6: der Tausch hat fuer jeden Mandanten eine aktive Ersatznummer hinter der alten Nummer abgelegt", async () => {
  assert.deepEqual(
    tauschErgebnisse.map((eintrag) => eintrag.ergebnis),
    ["ersatz_aktiv", "ersatz_aktiv", "ersatz_aktiv"],
  );
  const { alt, ersatz } = await paarVon(BETREIBER);
  const reihenfolge = (await nummernVon(BETREIBER)).map((nummer) => nummer.id);
  assert.ok(reihenfolge.indexOf(alt.id) < reihenfolge.indexOf(ersatz.id), "alte Nummer steht vor der Ersatznummer");
  assert.equal(alt.status, "active");
  assert.equal(ersatz.status, "active");
  assert.ok(ersatz.e164.startsWith("+1"));
});

test("Kriterium 6: ein Anruf ueber POST /api/calls geht nach dem Tausch von der Ersatznummer aus", async () => {
  const { ersatz } = await paarVon(BETREIBER);

  const antwort = await anrufen();

  assert.equal(antwort.status, HTTP_BAD_GATEWAY, "der Anrufstart scheitert erst beim Anbieter, nach resolve_outbound");
  const anruf = (await store.anrufeDesMandanten(BETREIBER)).find((eintrag) => eintrag.to === ZIEL);
  assert.equal(anruf.from, ersatz.e164);
});

test("Kriterium 6: das Dashboard zeigt ueber GET /api/state die Ersatznummer als aktive Nummer", async () => {
  const { ersatz } = await paarVon(BETREIBER);

  assert.equal(await aktiveNummerImDashboard(), ersatz.e164);
});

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

test("Kriterium 6: ohne aktive Ersatznummer bleibt die alte Nummer der Absender und die aktive Nummer im Dashboard", async () => {
  const { alt, ersatz } = await paarVon(BETREIBER);
  await nummerAendern(ersatz, { status: "failed" });

  assert.equal(await aktiveNummerImDashboard(), alt.e164);
});

test("Kriterium 6: die Tausch-Spur jedes Mandanten traegt den Schluessel tausch_ mit der alten Nummer", async () => {
  const mandanten = [BETREIBER, ...Object.keys(ALTE_NUMMERN)];
  const bilder = await Promise.all(mandanten.map((tenantId) => store.nummernbildVon(tenantId)));
  const spuren = bilder.flatMap((bild) => bild.provisioningJobs).filter((job) => job.kind === "number_swap");
  const erwartet = await Promise.all(mandanten.map(async (tenantId) => {
    const { alt, ersatz } = await paarVon(tenantId);
    return { numberId: ersatz.id, idempotencyKey: `tausch_${alt.id}` };
  }));
  assert.deepEqual(
    spuren
      .map((job) => ({ numberId: job.numberId, idempotencyKey: job.idempotencyKey }))
      .sort((a, b) => a.numberId.localeCompare(b.numberId)),
    erwartet.sort((a, b) => a.numberId.localeCompare(b.numberId)),
  );
});
