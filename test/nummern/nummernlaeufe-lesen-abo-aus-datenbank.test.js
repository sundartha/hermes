import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store/eingang.js";
import { runNummernAbgleich, runNummerntausch } from "../../src/nummern/eingang.ts";
import { runStuendlicherAbgleich } from "../../src/billing/eingang.ts";
import { runPlatformHoldEscalationSweep } from "../../src/anrufe/eingang.ts";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { makePgStoreMitSperre, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const GROSSZUEGIGE_FRIST_MS = 60_000;
const KUNDE = "t_abo_db_kunde";
const ZWEITER = "t_abo_db_zweiter";
const NEU = "t_abo_db_neu";
const NOW_MS = Date.parse("2026-08-27T16:45:00Z");
const MAX_AGE_MS = 86_400_000;
const ALT_GESPERRT = "2026-08-20T10:00:00Z";
const DEUTSCHE_NUMMER = "+4930123450071";

const runnerFuer = (db) => ({ withClient: (arbeit) => arbeit(db) });
const kundentabelleUnlesbar = (t, db) => stoereDatenbank(t, (text) => db.query(text), { tabelle: "tenant", bei: "lesen" });

const kontext = (db, mandant) => db.query("SELECT set_config('app.current_tenant', $1, false)", [mandant]);

async function datenbank() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  await instanzA(db);
  return db;
}

async function instanzA(db) {
  const store = makePgStoreMitSperre(runnerFuer(db), { einstellungenFristMs: GROSSZUEGIGE_FRIST_MS });
  await store.init();
  return { store, bereiche: speicherBereiche(store) };
}

async function kundeMitAbo(db, id) {
  await kontext(db, id);
  const { stripePlanSlug, stripeCurrentPeriodStart } = kontingentSaat();
  await db.query(
    "INSERT INTO tenant (id, status, idp_subject, country, abo_zustand, stripe_plan_slug, stripe_current_period_start) VALUES ($1, 'active', $1, 'US', 'aktiv', $2, $3)",
    [id, stripePlanSlug, stripeCurrentPeriodStart],
  );
}

async function nummer(db, { id, mandant, status, e164 = null, anbieterId = null, land = "US" }) {
  await kontext(db, mandant);
  await db.query(
    "INSERT INTO number (id, tenant_id, e164, provider, status, country, provider_number_id) VALUES ($1, $2, $3, 'telnyx', $4, $5, $6)",
    [id, mandant, e164, status, land, anbieterId],
  );
}

async function plattformBindung(db, e164) {
  await db.query(
    `INSERT INTO platform_number_use (id, e164, purpose, provider, provider_number_id, released_at)
     VALUES ($1, $2, 'outbound_ani', 'telnyx', NULL, NULL)`,
    [`pnu_hold_${e164}`, e164],
  );
}

async function instanzBBeendetAbo(db, mandant, { suspendedAt = new Date(NOW_MS).toISOString() } = {}) {
  await kontext(db, mandant);
  await db.query(
    "UPDATE tenant SET status = 'suspended', abo_zustand = 'beendet', suspended_at = $2 WHERE id = $1",
    [mandant, suspendedAt],
  );
}

async function instanzBGibtNummerZurueck(db, mandant) {
  await kontext(db, mandant);
  await db.query(
    "UPDATE tenant SET status = 'suspended', abo_zustand = 'beendet', suspended_at = $2, number_release_pending = true WHERE id = $1",
    [mandant, ALT_GESPERRT],
  );
}

function kaufSpion() {
  const gekauft = [];
  return { gekauft, provision: async (tenantId) => gekauft.push(tenantId) };
}

const STUMM = { log: () => {}, warn: () => {}, error: () => {} };

const nummernAbgleich = (bereiche, provision) =>
  runNummernAbgleich({
    bereiche,
    provision,
    numberProvisioner: null,
    auditStore: { record: async () => {} },
    eigeneVerbindung: () => null,
    logger: STUMM,
  });

const stuendlicherAbgleich = (bereiche, provision) =>
  runStuendlicherAbgleich({
    mandantFuerStripeKunde: async () => null,
    store: { findTenantByCustomer: async () => null },
    bereiche,
    provision,
    billing: { listEvents: async () => [] },
    abgleichDeps: {},
    logger: STUMM,
  });

const bindungenAusFrueheremLaufBekannt = (a) => a.store.plattformBindungenLesen();

async function mandantOhneAboAngaben(db, id, { status = "active", gesperrtSeit = null } = {}) {
  await kontext(db, id);
  await db.query("INSERT INTO tenant (id, status, suspended_at) VALUES ($1, $2, $3)", [id, status, gesperrtSeit]);
}

const deutscheNummer = (id, mandant, e164) => ({ id, mandant, status: "active", e164, anbieterId: `tel_${id}`, land: "DE" });

async function kundenMitUndOhneAbo() {
  const db = await datenbank();
  for (const id of ["t_ohne_abo_kauf", "t_ohne_abo_haengt"]) await mandantOhneAboAngaben(db, id);
  await mandantOhneAboAngaben(db, "t_ohne_abo_tausch", { status: "suspended" });
  await mandantOhneAboAngaben(db, "t_ohne_abo_hold", { gesperrtSeit: ALT_GESPERRT });
  for (const id of ["t_abo_kauf_1", "t_abo_kauf_2", "t_abo_haengt", "t_abo_tausch", "t_abo_beendet_hold"]) await kundeMitAbo(db, id);

  await nummer(db, { id: "num_ohne_abo_haengt", mandant: "t_ohne_abo_haengt", status: "provisioning" });
  await nummer(db, { id: "num_abo_haengt", mandant: "t_abo_haengt", status: "provisioning" });
  await nummer(db, deutscheNummer("num_ohne_abo_tausch", "t_ohne_abo_tausch", "+4930123450081"));
  await nummer(db, deutscheNummer("num_abo_tausch", "t_abo_tausch", "+4930123450082"));
  await nummer(db, deutscheNummer("num_ohne_abo_hold", "t_ohne_abo_hold", "+4930123450083"));
  await nummer(db, deutscheNummer("num_abo_beendet_hold", "t_abo_beendet_hold", "+4930123450084"));
  await plattformBindung(db, "+4930123450083");
  await plattformBindung(db, "+4930123450084");
  await instanzBGibtNummerZurueck(db, "t_abo_beendet_hold");

  const a = await instanzA(db);
  await bindungenAusFrueheremLaufBekannt(a);
  return a;
}

const lageMitUndOhneAbo = await kundenMitUndOhneAbo();

test("7a: der Nummern-Abgleich kauft keine Nummer fuer einen Kunden, dessen Abo eine andere Instanz nach dem Start beendet hat", async () => {
  const db = await datenbank();
  await kundeMitAbo(db, KUNDE);
  await kundeMitAbo(db, ZWEITER);
  const a = await instanzA(db);

  await instanzBBeendetAbo(db, KUNDE);

  const { gekauft, provision } = kaufSpion();
  await nummernAbgleich(a.bereiche, provision);
  assert.deepEqual(gekauft, [ZWEITER], "nur der Kunde mit laufendem Abo bekommt eine Nummer, der gekuendigte nicht");
});

test("7b: der Nummern-Abgleich kauft eine Nummer fuer einen Kunden, den eine andere Instanz nach dem Start angelegt hat", async () => {
  const db = await datenbank();
  const a = await instanzA(db);

  await kundeMitAbo(db, NEU);

  const { gekauft, provision } = kaufSpion();
  await nummernAbgleich(a.bereiche, provision);
  assert.deepEqual(gekauft, [NEU], "der neue Kunde mit laufendem Abo und ohne Nummer bekommt genau einen Kauf");
});

test("7c: der stuendliche Abgleich setzt einen haengenden Kauf nicht fort, wenn eine andere Instanz das Abo nach dem Start beendet hat", async () => {
  const db = await datenbank();
  await kundeMitAbo(db, KUNDE);
  await nummer(db, { id: "num_haengt", mandant: KUNDE, status: "provisioning" });
  const a = await instanzA(db);

  await instanzBBeendetAbo(db, KUNDE);

  const { gekauft, provision } = kaufSpion();
  await stuendlicherAbgleich(a.bereiche, provision);
  assert.deepEqual(gekauft, [], "fuer einen gekuendigten Kunden wird kein Kauf fortgesetzt");
});

test("7c Gegenprobe: mit laufendem Abo setzt der stuendliche Abgleich den haengenden Kauf genau einmal fort", async () => {
  const db = await datenbank();
  await kundeMitAbo(db, KUNDE);
  await nummer(db, { id: "num_haengt", mandant: KUNDE, status: "provisioning" });
  const a = await instanzA(db);

  const { gekauft, provision } = kaufSpion();
  await stuendlicherAbgleich(a.bereiche, provision);
  assert.deepEqual(gekauft, [KUNDE]);
});

async function tauschkandidatAnlegen(db) {
  await kundeMitAbo(db, KUNDE);
  await nummer(db, { id: "num_tausch", mandant: KUNDE, status: "active", e164: DEUTSCHE_NUMMER, anbieterId: "tel_tausch", land: "DE" });
}

const ids = (nummern) => nummern.map(({ id }) => id).sort();

test("7d: eine Nummer ist kein Tauschkandidat mehr, wenn eine andere Instanz das Abo ihres Kunden nach dem Start beendet hat", async () => {
  const db = await datenbank();
  await tauschkandidatAnlegen(db);
  const a = await instanzA(db);

  await instanzBBeendetAbo(db, KUNDE);

  assert.deepEqual(ids(await a.bereiche.nummern.nummerntauschKandidaten()), [], "fuer einen gekuendigten Kunden wird keine Nummer getauscht");
});

test("7d Gegenprobe: mit laufendem Abo ist die Nummer ausserhalb der kaufbaren Vorwahl ein Tauschkandidat", async () => {
  const db = await datenbank();
  await tauschkandidatAnlegen(db);
  const a = await instanzA(db);

  assert.deepEqual(ids(await a.bereiche.nummern.nummerntauschKandidaten()), ["num_tausch"]);
});

async function gehalteneNummerAnlegen(db) {
  await kundeMitAbo(db, KUNDE);
  await nummer(db, { id: "num_hold", mandant: KUNDE, status: "active", e164: DEUTSCHE_NUMMER, anbieterId: "tel_hold", land: "DE" });
  await plattformBindung(db, DEUTSCHE_NUMMER);
}

test("7e: die HOLD-Eskalation sieht eine Nummer, deren Rueckgabe eine andere Instanz nach dem Start vorgemerkt hat", async () => {
  const db = await datenbank();
  await gehalteneNummerAnlegen(db);
  const a = await instanzA(db);
  await bindungenAusFrueheremLaufBekannt(a);

  await instanzBGibtNummerZurueck(db, KUNDE);

  const kandidaten = await a.bereiche.ausfall.holdKandidaten({ nowMs: NOW_MS, maxAgeMs: MAX_AGE_MS });
  assert.deepEqual(ids(kandidaten), ["num_hold"], "die am Plattform-Hold haengende Nummer des gekuendigten Kunden wird eskaliert");
});

test("7f: ist die Kundentabelle nicht lesbar, kauft der Nummern-Abgleich nichts nach einem alten Stand", async (t) => {
  const db = await datenbank();
  await kundeMitAbo(db, KUNDE);
  const a = await instanzA(db);
  const stoerung = await kundentabelleUnlesbar(t, db);

  const { gekauft, provision } = kaufSpion();
  await nummernAbgleich(a.bereiche, provision);
  assert.deepEqual(gekauft, [], "kein Kauf nach einem alten Stand");
  await stoerung.beheben();
});

test("7f: ist die Kundentabelle nicht lesbar, setzt der stuendliche Abgleich keinen Kauf nach einem alten Stand fort", async (t) => {
  const db = await datenbank();
  await kundeMitAbo(db, KUNDE);
  await nummer(db, { id: "num_haengt", mandant: KUNDE, status: "provisioning" });
  const a = await instanzA(db);
  const stoerung = await kundentabelleUnlesbar(t, db);

  const { gekauft, provision } = kaufSpion();
  await stuendlicherAbgleich(a.bereiche, provision);
  assert.deepEqual(gekauft, [], "kein Kauf nach einem alten Stand");
  await stoerung.beheben();
});

test("7f: ist die Kundentabelle nicht lesbar, tauscht der Nummerntausch nichts und gilt als gescheitert", async (t) => {
  const db = await datenbank();
  await tauschkandidatAnlegen(db);
  const a = await instanzA(db);
  const stoerung = await kundentabelleUnlesbar(t, db);

  const anbieter = [];
  const numberProvisioning = () =>
    new Proxy({}, { get: (_ziel, name) => async () => { anbieter.push(String(name)); throw new Error("Anbieter darf nicht gerufen werden"); } });
  const lauf = runNummerntausch({
    store: a.store,
    config: { provisioning: { provisioningEnabled: true, maxNumbersPerTenant: 1 } },
    numberProvisioning,
    sipRegistrar: null,
    inboundTrunkSchreiber: null,
    logger: STUMM,
  });
  await assert.rejects(lauf, { message: stoerung.meldung }, "der Lauf bricht ab, statt nach einem alten Stand zu tauschen");
  assert.deepEqual(anbieter, [], "beim Anbieter wird nichts gesucht oder gekauft");
  await stoerung.beheben();
});

test("7f: ist die Kundentabelle nicht lesbar, meldet die HOLD-Eskalation nichts nach einem alten Stand", async (t) => {
  const db = await datenbank();
  await gehalteneNummerAnlegen(db);
  await instanzBGibtNummerZurueck(db, KUNDE);
  const a = await instanzA(db);
  await bindungenAusFrueheremLaufBekannt(a);
  const stoerung = await kundentabelleUnlesbar(t, db);

  t.mock.method(console, "error", () => {});
  const meldungen = [];
  t.mock.method(globalThis, "fetch", async () => {
    meldungen.push("vorfall");
    return new Response(null, { status: 200 });
  });
  await runPlatformHoldEscalationSweep({
    holdInZustellung: new Set(),
    store: a.store,
    config: {
      billing: { platformHoldEscalationMaxAgeMs: MAX_AGE_MS, betterstackAlertUrl: "https://eingang.example.test/vorfall" },
      mail: {},
    },
    audit: (action) => meldungen.push(action),
    messaging: () => ({ sendSms: async () => meldungen.push("sms") }),
    mailer: { sendMail: async () => meldungen.push("mail") },
    nowMs: NOW_MS,
  });
  assert.deepEqual(meldungen, [], "keine Eskalation nach einem alten Stand");
  await stoerung.beheben();
});

test("7h: der Nummern-Abgleich kauft fuer jeden der zwei Kunden mit Abo und ohne Nummer, fuer einen Mandanten ohne Abo-Angabe nicht", async () => {
  const { gekauft, provision } = kaufSpion();
  await nummernAbgleich(lageMitUndOhneAbo.bereiche, provision);
  assert.deepEqual(gekauft.toSorted(), ["t_abo_kauf_1", "t_abo_kauf_2"]);
});

test("7h: der stuendliche Abgleich setzt nur den haengenden Kauf des Kunden mit Abo fort, nicht den eines Mandanten ohne Abo-Angabe", async () => {
  const { gekauft, provision } = kaufSpion();
  await stuendlicherAbgleich(lageMitUndOhneAbo.bereiche, provision);
  assert.deepEqual(gekauft, ["t_abo_haengt"]);
});

test("7h: getauscht wird nur die deutsche Nummer des Kunden mit Abo, nicht die eines nicht freigeschalteten Mandanten ohne Abo-Angabe und keine, die die Plattform selbst nutzt", async () => {
  assert.deepEqual(ids(await lageMitUndOhneAbo.bereiche.nummern.nummerntauschKandidaten()), ["num_abo_tausch"]);
});

test("7h: eskaliert wird nur die Nummer, deren Rueckgabe vorgemerkt ist, nicht die eines Mandanten ohne Abo-Angabe", async () => {
  const kandidaten = await lageMitUndOhneAbo.bereiche.ausfall.holdKandidaten({ nowMs: NOW_MS, maxAgeMs: MAX_AGE_MS });
  assert.deepEqual(ids(kandidaten), ["num_abo_beendet_hold"]);
});
