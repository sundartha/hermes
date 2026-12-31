import assert from "node:assert/strict";
import { test } from "node:test";

import { E164, NUMMER_ID, OFFENER_KAUF, aufbau } from "./zwei-server-hilfen.js";

const ZEITGRENZE = { timeout: 60_000 };
const REFERENZ = `hermes-${NUMMER_ID}`;
const EIN_DOLLAR_MIETE = { currency: "USD", upfrontMicroCents: 300_000_000, monthlyMicroCents: 100_000_000 };
const EIN_DOLLAR_IN_CENT = 92;

const NUMMER = "SELECT status, e164, monthly_cost_cents AS preis, kauf_aufgegeben_at IS NOT NULL AS aufgegeben FROM number";
const AUFTRAG = "SELECT status FROM provisioning_job";
const MIETEN = "SELECT number_id, cost_cents::int AS betrag FROM usage_event WHERE kind = 'number_month'";
const ANSPRUCH_ABGELAUFEN = "UPDATE number SET kauf_anspruch_bis = now() - interval '1 second'";
const statusSperren = (status) => `
  CREATE FUNCTION test_status_sperre() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
  CREATE TRIGGER test_status_sperre BEFORE UPDATE ON number FOR EACH ROW WHEN (NEW.status = '${status}') EXECUTE FUNCTION test_status_sperre();`;
const STATUS_FREIGEBEN = "DROP TRIGGER test_status_sperre ON number";

const GEKAUFT = { status: "active", e164: E164, preis: EIN_DOLLAR_IN_CENT, aufgegeben: false };
const EINE_MIETE = [{ number_id: NUMMER_ID, betrag: EIN_DOLLAR_IN_CENT }];

async function offenerKauf(t) {
  const umgebung = await aufbau(t, { mitMiete: true });
  await umgebung.anlegen(OFFENER_KAUF);
  umgebung.telnyx.angebote = [{ e164: E164, price: EIN_DOLLAR_MIETE }];
  return { ...umgebung, a: await umgebung.server(), b: await umgebung.server() };
}

async function einmalGekauft({ telnyx, lesen }) {
  assert.deepEqual(telnyx.bestellungen, [REFERENZ], "genau eine Bestellung beim Anbieter");
  assert.deepEqual(await lesen(NUMMER), [GEKAUFT]);
  assert.deepEqual(await lesen(AUFTRAG), [{ status: "done" }]);
  assert.deepEqual(await lesen(MIETEN), EINE_MIETE);
}

function haltepunkt() {
  const erreicht = Promise.withResolvers();
  const weiter = Promise.withResolvers();
  const anhalten = () => {
    erreicht.resolve();
    return weiter.promise;
  };
  return { anhalten, erreicht: erreicht.promise, weiter: weiter.resolve };
}

const nichtAnhalten = async () => {};

async function bUebernimmtWaehrendASucht(umgebung) {
  const { a, b, telnyx, ausfuehren } = umgebung;
  const sucheVonA = haltepunkt();
  telnyx.beiSuche = sucheVonA.anhalten;
  await a.ausloesen();
  await sucheVonA.erreicht;
  telnyx.beiSuche = nichtAnhalten;
  await ausfuehren(ANSPRUCH_ABGELAUFEN);
  const bestellungVonB = haltepunkt();
  telnyx.nachAnnahme = bestellungVonB.anhalten;
  await b.ausloesen();
  await bestellungVonB.erreicht;
  telnyx.nachAnnahme = nichtAnhalten;
  return { sucheVonA, bestellungVonB };
}

test("Hat Server A gekauft, liest Server B ohne Nachladen die aktive Nummer mit Rufnummer, Anbieter-Kennung und Monatspreis", ZEITGRENZE, async (t) => {
  const { a, b } = await offenerKauf(t);

  await a.ausloesen();
  await a.abarbeiten();

  const [{ status, e164, providerNumberId, monthlyCostCents }] = await b.nummern();
  assert.deepEqual({ status, e164, providerNumberId, monthlyCostCents }, { status: "active", e164: E164, providerNumberId: "pn_ausloesen", monthlyCostCents: EIN_DOLLAR_IN_CENT });
});

test("Bearbeiten zwei Server gleichzeitig denselben Auftrag, gibt es eine Bestellung, eine aktive Nummer, einen erledigten Auftrag und eine Miete", ZEITGRENZE, async (t) => {
  const umgebung = await offenerKauf(t);
  const server = [umgebung.a, umgebung.b];

  await Promise.all(server.map((einer) => einer.ausloesen()));
  await Promise.all(server.map((einer) => einer.abarbeiten()));

  await einmalGekauft(umgebung);
});

test("Laesst sich die bestellte Nummer nicht aktivieren, bleibt sie in Einrichtung und kostet keine Miete, und ein anderer Server aktiviert sie ohne zweite Bestellung", ZEITGRENZE, async (t) => {
  const umgebung = await offenerKauf(t);
  const { a, b, lesen, ausfuehren } = umgebung;
  await ausfuehren(statusSperren("active"));

  await a.ausloesen();
  await a.abarbeiten();
  await a.monatslauf();

  assert.deepEqual(await lesen(NUMMER), [{ status: "provisioning", e164: null, preis: EIN_DOLLAR_IN_CENT, aufgegeben: false }], "eine bezahlte Bestellung darf nie als gescheitert gelten");
  assert.deepEqual(await lesen(MIETEN), [], "der Kunde hat noch keine Nummer");
  await ausfuehren(STATUS_FREIGEBEN);
  await b.ausloesen();
  await b.abarbeiten();
  await b.monatslauf();
  await einmalGekauft(umgebung);
});

test("Sind drei Bestellungen gescheitert, ist der Kauf fuer alle Server aufgegeben", ZEITGRENZE, async (t) => {
  const { a, b, telnyx, lesen } = await offenerKauf(t);
  const angebote = ["+12025550171", "+12025550172", "+12025550173", "+12025550174"];
  telnyx.angebote = angebote.map((e164) => ({ e164 }));
  telnyx.lehntAb = angebote;

  await a.ausloesen();
  await a.abarbeiten();

  const [{ status, aufgegeben }] = await lesen(NUMMER);
  assert.deepEqual({ status, aufgegeben }, { status: "failed", aufgegeben: true });
  const antwort = await b.ausloesen();
  await b.abarbeiten();
  assert.equal(antwort.error, "nummernkauf_aufgegeben", JSON.stringify(antwort));
  assert.deepEqual(telnyx.bestellungen, [REFERENZ, REFERENZ, REFERENZ]);
});

test("Verschwindet die Nummer aus der Datenbank, bevor der Lauf den Kauf beansprucht, fragt und bestellt er beim Anbieter nichts", ZEITGRENZE, async (t) => {
  const { a, telnyx, lesen } = await offenerKauf(t);
  a.nummerVerschwindetVorDemKaufanspruch();

  await a.ausloesen();
  await a.abarbeiten();

  assert.deepEqual(await lesen(NUMMER), [], "Aufbau: die Zeile ist weg");
  assert.deepEqual([telnyx.anfragen, telnyx.bestellungen], [0, []], "ohne Zeile gehoert die gekaufte Nummer niemandem");
});

test("Hat Server B den Kauf uebernommen, waehrend Server A noch suchte, bestellt A nicht mehr", ZEITGRENZE, async (t) => {
  const umgebung = await offenerKauf(t);
  const { a, b } = umgebung;
  const { sucheVonA, bestellungVonB } = await bUebernimmtWaehrendASucht(umgebung);

  sucheVonA.weiter();
  await a.abarbeiten();
  bestellungVonB.weiter();
  await b.abarbeiten();

  await einmalGekauft(umgebung);
});

test("Findet Server A nichts, nachdem Server B den Kauf uebernommen und bestellt hat, gilt die Nummer nicht als gescheitert", ZEITGRENZE, async (t) => {
  const umgebung = await offenerKauf(t);
  const { a, b, telnyx, lesen } = umgebung;
  const { sucheVonA, bestellungVonB } = await bUebernimmtWaehrendASucht(umgebung);

  telnyx.angebote = [];
  sucheVonA.weiter();
  await a.abarbeiten();
  const waehrendBKauft = await lesen(NUMMER);
  bestellungVonB.weiter();
  await b.abarbeiten();

  assert.equal(waehrendBKauft[0].status, "provisioning", "die Bestellung von B ist angenommen und bezahlt");
  await einmalGekauft(umgebung);
});

test("Kommt die Antwort auf die Bestellung von Server A erst, nachdem Server B sie uebernommen hat, bleibt es bei einer aktiven Nummer und einer Miete", ZEITGRENZE, async (t) => {
  const umgebung = await offenerKauf(t);
  const { a, b, telnyx, ausfuehren } = umgebung;
  const bestellungVonA = haltepunkt();
  telnyx.nachAnnahme = bestellungVonA.anhalten;
  await a.ausloesen();
  await bestellungVonA.erreicht;
  await ausfuehren(ANSPRUCH_ABGELAUFEN);
  await b.ausloesen();
  await b.abarbeiten();

  bestellungVonA.weiter();
  await a.abarbeiten();

  await einmalGekauft(umgebung);
});
