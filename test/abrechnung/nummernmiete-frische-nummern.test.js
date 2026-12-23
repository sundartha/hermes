import assert from "node:assert/strict";
import { test } from "node:test";

import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { makeMetering } from "../../src/billing/eingang.ts";
import { makeMemoryQueue, makeProvisioningOrchestrator } from "../../src/nummern/eingang.ts";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { nummerEinfuegen, tauschspurEinfuegen } from "../helpers/nummern-in-datenbank.js";
import { makePgStoreMitSperre, makePgTestStore } from "../pg-helpers.js";

const GRENZE = { timeout: 20_000 };
const MONAT = "2027-03";
const JETZT = "2027-03-10T08:15:00.000Z";
const MIETE_CENT = 115;
const KUNDE_X = "t_miete_frisch_x";
const KUNDE_Y = "t_miete_frisch_y";
const BUCHUNG_FEHLGESCHLAGEN = "[number-month] Buchung fehlgeschlagen";

const MANDANT_SETZEN = "SELECT set_config('app.current_tenant', $1, false)";
const KUNDE_ANLEGEN = `INSERT INTO tenant (id, status, stripe_plan_slug, stripe_current_period_start, abo_zustand)
  VALUES ($1, 'active', 'starter', $2, 'aktiv')`;
const MIETEN_SQL = `SELECT id, cost_cents::int AS cost_cents FROM usage_event
  WHERE tenant_id = $1 AND kind = 'number_month' ORDER BY id`;
const FREIGEBEN_SQL = "UPDATE number SET status = 'released' WHERE id = $1";
const NUMMERN_LESEN = /^\s*SELECT[\s\S]*\bFROM\s+(number|nummern_aller_mandanten)\b/i;
const PERIODENBEGINN_SEKUNDEN = Date.parse("2027-03-01T00:00:00.000Z") / 1000;

const mieteId = (numberId) => `ue_numbermonth_${numberId}_${MONAT}`;
const beleg = (numberId) => ({ id: mieteId(numberId), cost_cents: MIETE_CENT });

function orchestratorAuf(store) {
  return makeProvisioningOrchestrator({
    store,
    config: withConfigNamespaces({ ...OHNE_EL_ZUGANG, paymentEnabled: true, maxNumbers: 5, maxNumbersPerTenant: 5 }),
    queue: makeMemoryQueue(),
    billing: {},
    metering: makeMetering({ store }),
    numberProvisioning: () => ({}),
    handleProvisionJob: async () => ({}),
    resolveProvisionRetry: () => ({ ok: false }),
    audit: () => {},
    classifyQueuedProvisioningJobs: () => ({ close: [], hold: [], redrive: [] }),
  });
}

async function serverStarten(runner) {
  const stoerung = { nummern: false };
  const store = makePgStoreMitSperre({
    withClient: (arbeit) =>
      runner.withClient((client) =>
        arbeit({
          ...client,
          query: async (text, werte) => {
            if (stoerung.nummern && NUMMERN_LESEN.test(text)) throw new Error("Datenbank antwortet nicht");
            return client.query(text, werte);
          },
        }),
      ),
  });
  await store.init();
  const orchestrator = orchestratorAuf(store);
  return {
    store,
    monatslauf: (optionen) => orchestrator.settleDueNumberMonthMeters(optionen),
    nummernUnlesbar: () => {
      stoerung.nummern = true;
    },
    nummernLesbar: () => {
      stoerung.nummern = false;
    },
  };
}

async function zweiServer(t) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(JETZT) });
  t.mock.method(console, "log", () => {});
  const fehlerausgabe = t.mock.method(console, "error", () => {});
  const { db, runner } = await makePgTestStore();
  for (const kunde of [KUNDE_X, KUNDE_Y]) {
    await db.query(MANDANT_SETZEN, [kunde]);
    await db.query(KUNDE_ANLEGEN, [kunde, PERIODENBEGINN_SEKUNDEN]);
  }
  let laufendeNummer = 0;
  const nummerAktiv = async (id, tenantId = KUNDE_X) => {
    laufendeNummer += 1;
    await nummerEinfuegen(db, {
      id,
      tenantId,
      e164: `+1415555${String(laufendeNummer).padStart(4, "0")}`,
      country: "US",
      providerNumberId: `pn_${id}`,
      monthlyCostCents: MIETE_CENT,
    });
  };
  const freigeben = async (id, tenantId = KUNDE_X) => {
    await db.query(MANDANT_SETZEN, [tenantId]);
    await db.query(FREIGEBEN_SQL, [id]);
  };
  const tauschen = (alt, ersatz) => tauschspurEinfuegen(db, { tenantId: KUNDE_X, alt, ersatz, createdAt: JETZT });
  const mieten = async (kunde = KUNDE_X) => {
    await db.query(MANDANT_SETZEN, [kunde]);
    return (await db.query(MIETEN_SQL, [kunde])).rows.map((zeile) => ({ ...zeile }));
  };
  const meldungen = () => fehlerausgabe.mock.calls.map(({ arguments: teile }) => teile.map(String).join(" "));
  return { runner, nummerAktiv, freigeben, tauschen, mieten, meldungen, starten: () => serverStarten(runner) };
}

const monatsbelegVon = (numberId) => ({
  id: mieteId(numberId),
  tenantId: KUNDE_X,
  callId: null,
  numberId,
  kind: USAGE_EVENT_KIND.NUMBER_MONTH,
  quantity: 1,
  costCents: MIETE_CENT,
  occurredAt: JETZT,
});

test("Aktiviert Server A eine Nummer, nachdem Server B gestartet ist, bucht der Monatslauf auf B genau einen Beleg mit ihrem Monatspreis", GRENZE, async (t) => {
  const welt = await zweiServer(t);
  const b = await welt.starten();
  await welt.nummerAktiv("num_neu_von_a");

  const ergebnis = await b.monatslauf();

  assert.deepEqual(await welt.mieten(), [beleg("num_neu_von_a")], "B bucht die Miete der Nummer, die A nach Bs Start aktiviert hat");
  assert.deepEqual(ergebnis, { gebucht: 1 });
});

test("Hat Server A eine Nummer freigegeben, die Server B beim Start noch aktiv gesehen hat, bucht B fuer sie keinen Monat", GRENZE, async (t) => {
  const welt = await zweiServer(t);
  await welt.nummerAktiv("num_freigegeben");
  const b = await welt.starten();
  await welt.freigeben("num_freigegeben");

  const ergebnis = await b.monatslauf();

  assert.deepEqual(await welt.mieten(), [], "eine freigegebene Nummer kostet keine Miete");
  assert.deepEqual(ergebnis, { gebucht: 0 });
});

test("Hat Server A nach dem Start von B getauscht und den Monat der alten Nummer gebucht, bucht B fuer die Ersatznummer keinen zweiten Beleg", GRENZE, async (t) => {
  const welt = await zweiServer(t);
  await welt.nummerAktiv("num_alt");
  await welt.nummerAktiv("num_ersatz");
  const a = await welt.starten();
  const b = await welt.starten();
  await welt.tauschen("num_alt", "num_ersatz");
  await welt.freigeben("num_alt");
  await a.store.recordUsageEventBestaetigt(monatsbelegVon("num_alt"));

  const ergebnis = await b.monatslauf();

  assert.deepEqual(await welt.mieten(), [beleg("num_alt")], "der Platz ist in diesem Monat schon bezahlt, die Ersatznummer kostet nicht noch einmal");
  assert.deepEqual(ergebnis, { gebucht: 0 });
});

for (const [art, optionen] of [
  ["Lauf ueber alle Kunden", undefined],
  ["Lauf fuer einen Kunden", { tenantId: KUNDE_X }],
]) {
  test(`${art}: Sind die Nummern nicht lesbar, wird nichts gebucht und der Fehler gemeldet; der naechste Lauf bucht genau einen Beleg`, GRENZE, async (t) => {
    const welt = await zweiServer(t);
    const b = await welt.starten();
    await welt.nummerAktiv("num_stoerung");
    b.nummernUnlesbar();

    const gestoert = await b.monatslauf(optionen);

    assert.deepEqual(gestoert, { gebucht: 0 });
    assert.deepEqual(await welt.mieten(), [], "ohne gelesene Nummern wird nichts gebucht");
    assert.ok(
      welt.meldungen().some((zeile) => zeile.startsWith(BUCHUNG_FEHLGESCHLAGEN)),
      `erwartet die Meldung ${BUCHUNG_FEHLGESCHLAGEN}, bekommen: ${JSON.stringify(welt.meldungen())}`,
    );

    b.nummernLesbar();
    const geheilt = await b.monatslauf(optionen);

    assert.deepEqual(geheilt, { gebucht: 1 });
    assert.deepEqual(await welt.mieten(), [beleg("num_stoerung")]);
  });
}

test("Laufen die Monatslaeufe beider Server gleichzeitig, gibt es je Nummer und Monat genau einen Beleg", GRENZE, async (t) => {
  const welt = await zweiServer(t);
  const a = await welt.starten();
  const b = await welt.starten();
  await welt.nummerAktiv("num_eins");
  await welt.nummerAktiv("num_zwei");

  await Promise.all([a.monatslauf(), b.monatslauf(), a.monatslauf({ tenantId: KUNDE_X }), b.monatslauf({ tenantId: KUNDE_X })]);

  assert.deepEqual(await welt.mieten(), [beleg("num_eins"), beleg("num_zwei")]);
});

test("Der Monatslauf fuer einen Kunden bucht nur dessen Nummern", GRENZE, async (t) => {
  const welt = await zweiServer(t);
  const b = await welt.starten();
  await welt.nummerAktiv("num_x", KUNDE_X);
  await welt.nummerAktiv("num_y", KUNDE_Y);

  const ergebnis = await b.monatslauf({ tenantId: KUNDE_X });

  assert.deepEqual(ergebnis, { gebucht: 1 });
  assert.deepEqual(await welt.mieten(KUNDE_X), [beleg("num_x")]);
  assert.deepEqual(await welt.mieten(KUNDE_Y), [], "die Nummer eines anderen Kunden bleibt in diesem Lauf unberuehrt");
});
