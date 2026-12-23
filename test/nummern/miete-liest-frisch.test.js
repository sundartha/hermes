import assert from "node:assert/strict";
import { test } from "node:test";

import { NUMBER_SWAP_JOB } from "../../src/begriffe/nummern-vergabe.ts";
import { E164, FREMDER_MANDANT, MANDANT, NUMMER_ID, aufbau } from "./zwei-server-hilfen.js";

const ZEITGRENZE = { timeout: 60_000 };
const BUCHUNGSZEIT = "2027-03-10T08:15:00.000Z";
const MIETE_IN_CENT = 92;
const EIN_DOLLAR = { currency: "USD", upfrontMicroCents: 100_000_000, monthlyMicroCents: 100_000_000 };
const ERSATZ_ID = "num_ersatz";
const FREMDE_NUMMER = "num_fremd";
const MIETEN = "SELECT id, cost_cents::int AS betrag FROM usage_event WHERE kind = 'number_month' ORDER BY id";
const BUCHUNG_SCHREIBEN = /^\s*INSERT INTO usage_event\b/;
const MONATSLAUF_FEHLGESCHLAGEN = "[number-month] Buchung fehlgeschlagen:";

const FREIGEGEBEN = `UPDATE number SET status = 'released' WHERE id = '${NUMMER_ID}'`;

const aktiveNummer = (id, tenantId = MANDANT) => ({ id, tenantId, status: "active", country: "US", monthlyCostCents: MIETE_IN_CENT });
const AKTIVE_NUMMER = { numbers: [aktiveNummer(NUMMER_ID)] };
const TAUSCH = {
  numbers: [aktiveNummer(ERSATZ_ID)],
  provisioningJobs: [{ id: "job_ersatz", tenantId: MANDANT, numberId: ERSATZ_ID, kind: NUMBER_SWAP_JOB, idempotencyKey: `tausch_${NUMMER_ID}`, status: "done" }],
};

const mieteFuer = (numberId) => [{ id: `ue_numbermonth_${numberId}_2027-03`, betrag: MIETE_IN_CENT }];

async function imMaerz(t) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(BUCHUNGSZEIT) });
  return aufbau(t, { mitMiete: true });
}

const gemeldeteAusfaelle = () => {
  const { calls: fehlermeldungen } = console.error.mock;
  return fehlermeldungen.filter(({ arguments: [zeile] }) => zeile === MONATSLAUF_FEHLGESCHLAGEN).length;
};

const AUSLOESER = [
  ["der stuendliche Monatslauf", (server) => server.monatslauf()],
  ["der Anstoss fuer den Kunden", (server) => server.ausloesen()],
];

for (const [wer, bucht] of AUSLOESER)
  test(`Hat Server A nach dem Start von B eine Nummer gekauft, bucht ${wer} von B genau eine Miete zum Monatspreis der Nummer`, ZEITGRENZE, async (t) => {
    const { telnyx, server, lesen } = await imMaerz(t);
    const [a, b] = [await server(), await server()];
    telnyx.angebote = [{ e164: E164, price: EIN_DOLLAR }];
    a.stoerung.bei = BUCHUNG_SCHREIBEN;
    const { numberId } = await a.ausloesen();
    await a.abarbeiten();
    assert.deepEqual(await lesen("SELECT status FROM number"), [{ status: "active" }], "Aufbau: A hat gekauft");
    assert.deepEqual(await lesen(MIETEN), [], "Aufbau: A konnte die Miete nicht mehr buchen");

    await bucht(b);
    await bucht(b);

    assert.deepEqual(await lesen(MIETEN), mieteFuer(numberId));
  });

test("Hat Server A eine Nummer nach dem Start von B freigegeben, bucht B dafuer keine Miete", ZEITGRENZE, async (t) => {
  const { server, lesen, anlegen, ausfuehren } = await imMaerz(t);
  await anlegen(AKTIVE_NUMMER);
  const b = await server();
  await ausfuehren(FREIGEGEBEN);

  await b.monatslauf();

  assert.deepEqual(await lesen(MIETEN), [], "eine freigegebene Nummer kostet den Kunden nichts mehr");
});

test("Tauscht Server A eine Nummer, deren Monat schon gebucht ist, bucht B fuer die Ersatznummer keine zweite Miete, auch nicht nach der Freigabe der alten", ZEITGRENZE, async (t) => {
  const { server, lesen, anlegen, ausfuehren } = await imMaerz(t);
  await anlegen(AKTIVE_NUMMER);
  const b = await server();
  await b.monatslauf();
  assert.deepEqual(await lesen(MIETEN), mieteFuer(NUMMER_ID), "Aufbau: der Monat der alten Nummer ist gebucht");

  await anlegen(TAUSCH);
  await b.monatslauf();
  await ausfuehren(FREIGEGEBEN);
  await b.monatslauf();

  assert.deepEqual(await lesen(MIETEN), mieteFuer(NUMMER_ID), "alte und neue Nummer sind derselbe Platz, der Monat kostet einmal");
});

test("Tauscht Server A eine Nummer, deren Monat noch nicht gebucht ist, bucht B genau eine Miete, und zwar fuer die Ersatznummer", ZEITGRENZE, async (t) => {
  const { server, lesen, anlegen } = await imMaerz(t);
  await anlegen(AKTIVE_NUMMER);
  const b = await server();
  await anlegen(TAUSCH);

  await b.monatslauf();

  assert.deepEqual(await lesen(MIETEN), mieteFuer(ERSATZ_ID));
});

const NICHT_LESBAR = [
  ["des Verzeichnisses aller Nummern", /FROM nummern_aller_mandanten\b/],
  ["der Nummern des Kunden", /^\s*SELECT[\s\S]*FROM number\b/],
  ["der Tausch-Spuren", /^\s*SELECT[\s\S]*FROM provisioning_job\b/],
  ["des Kunden", /^\s*SELECT[\s\S]*FROM tenant\b/],
];

for (const [was, abfrage] of NICHT_LESBAR)
  test(`Scheitert das Lesen ${was}, bucht der Monatslauf nichts und meldet es, der naechste Lauf bucht genau eine Miete`, ZEITGRENZE, async (t) => {
    const { server, lesen, anlegen } = await imMaerz(t);
    await anlegen(AKTIVE_NUMMER);
    const b = await server();
    b.stoerung.bei = abfrage;

    await b.monatslauf();

    assert.deepEqual(await lesen(MIETEN), [], "ohne lesbaren Stand wird keine Miete gebucht");
    assert.equal(gemeldeteAusfaelle(), 1, `der Ausfall steht einmal als ${MONATSLAUF_FEHLGESCHLAGEN} im Log`);

    b.stoerung.bei = null;
    await b.monatslauf();
    await b.monatslauf();

    assert.deepEqual(await lesen(MIETEN), mieteFuer(NUMMER_ID));
  });

test("Buchen zwei Server gleichzeitig, entsteht je Nummer und Monat genau eine Miete", ZEITGRENZE, async (t) => {
  const { server, lesen, anlegen } = await imMaerz(t);
  await anlegen(AKTIVE_NUMMER);
  await anlegen({ numbers: [aktiveNummer(FREMDE_NUMMER, FREMDER_MANDANT)] }, FREMDER_MANDANT);
  const [a, b] = [await server(), await server()];

  await Promise.all([a.monatslauf(), b.monatslauf()]);

  assert.deepEqual(await lesen(MIETEN), mieteFuer(NUMMER_ID));
  assert.deepEqual(await lesen(MIETEN, FREMDER_MANDANT), mieteFuer(FREMDE_NUMMER));
});
