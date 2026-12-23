import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche, zustandsFunktionen } from "../../src/store.js";
import { runNummernAbgleich, starteNummerntausch } from "../../src/nummern/eingang.ts";
import { runStuendlicherAbgleich } from "../../src/billing/eingang.ts";
import { runPlatformHoldEscalationSweep } from "../../src/anrufe/eingang.ts";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const GROSSZUEGIGE_FRIST_MS = 60_000;
const KUNDE = "t_abo_db_kunde";
const ZWEITER = "t_abo_db_zweiter";
const NEU = "t_abo_db_neu";
const LESEFEHLER = "tenant-Tabelle nicht lesbar";
const NOW_MS = Date.parse("2026-08-27T16:45:00Z");
const MAX_AGE_MS = 86_400_000;
const ALT_GESPERRT = "2026-08-20T10:00:00Z";
const DEUTSCHE_NUMMER = "+4930123450071";
const VIELE_KUNDEN = 25;

const liestTenant = (text) => /\bFROM\s+tenant\b/i.test(String(text));

function runnerFuer(db, zustand) {
  const stand = zustand;
  return {
    withClient: (arbeit) =>
      arbeit({
        query: async (text, werte) => {
          if (stand.tenantKaputt && liestTenant(text)) throw new Error(LESEFEHLER);
          if (stand.zaehlen && liestTenant(text)) stand.tenantAbfragen += 1;
          return db.query(text, werte);
        },
        exec: (sql) => db.exec(sql),
      }),
  };
}

const kontext = (db, mandant) => db.query("SELECT set_config('app.current_tenant', $1, false)", [mandant]);

async function datenbank() {
  const db = await pgliteAlsRolleOhneSuperuser();
  await instanzA(db);
  return db;
}

async function instanzA(db) {
  const stand = { tenantKaputt: false, zaehlen: false, tenantAbfragen: 0 };
  const store = makePgStoreMitSperre(runnerFuer(db, stand), { einstellungenFristMs: GROSSZUEGIGE_FRIST_MS });
  Object.assign(store, zustandsFunktionen(store));
  await store.init();
  return { store, stand, bereiche: speicherBereiche(store) };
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
     VALUES ('pnu_hold_abo_db', $1, 'outbound_ani', 'telnyx', NULL, NULL)`,
    [e164],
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

function logSpion() {
  const zeilen = [];
  const schreiben = (...teile) => zeilen.push(teile.join(" "));
  return { zeilen, logger: { log: () => {}, warn: schreiben, error: schreiben } };
}

const nummernAbgleich = (bereiche, provision, logger) =>
  runNummernAbgleich({
    bereiche,
    provision,
    numberProvisioner: null,
    auditStore: { record: async () => {} },
    eigeneVerbindung: () => null,
    logger,
  });

const stuendlicherAbgleich = (bereiche, provision, logger) =>
  runStuendlicherAbgleich({
    store: { findTenantByCustomer: async () => null },
    bereiche,
    provision,
    anrufe: async () => {},
    billing: { listEvents: async () => [] },
    abgleichDeps: {},
    logger,
  });

test("7a: der Nummern-Abgleich kauft keine Nummer fuer einen Kunden, dessen Abo eine andere Instanz nach dem Start beendet hat", async () => {
  const db = await datenbank();
  await kundeMitAbo(db, KUNDE);
  await kundeMitAbo(db, ZWEITER);
  const a = await instanzA(db);

  await instanzBBeendetAbo(db, KUNDE);

  const { gekauft, provision } = kaufSpion();
  await nummernAbgleich(a.bereiche, provision, logSpion().logger);
  assert.deepEqual(gekauft, [ZWEITER], "nur der Kunde mit laufendem Abo bekommt eine Nummer, der gekuendigte nicht");
});

test("7b: der Nummern-Abgleich kauft eine Nummer fuer einen Kunden, den eine andere Instanz nach dem Start angelegt hat", async () => {
  const db = await datenbank();
  const a = await instanzA(db);

  await kundeMitAbo(db, NEU);

  const { gekauft, provision } = kaufSpion();
  await nummernAbgleich(a.bereiche, provision, logSpion().logger);
  assert.deepEqual(gekauft, [NEU], "der neue Kunde mit laufendem Abo und ohne Nummer bekommt genau einen Kauf");
});

test("7c: der stuendliche Abgleich setzt einen haengenden Kauf nicht fort, wenn eine andere Instanz das Abo nach dem Start beendet hat", async () => {
  const db = await datenbank();
  await kundeMitAbo(db, KUNDE);
  await nummer(db, { id: "num_haengt", mandant: KUNDE, status: "provisioning" });
  const a = await instanzA(db);

  await instanzBBeendetAbo(db, KUNDE);

  const { gekauft, provision } = kaufSpion();
  await stuendlicherAbgleich(a.bereiche, provision, logSpion().logger);
  assert.deepEqual(gekauft, [], "fuer einen gekuendigten Kunden wird kein Kauf fortgesetzt");
});

test("7c Gegenprobe: mit laufendem Abo setzt der stuendliche Abgleich den haengenden Kauf genau einmal fort", async () => {
  const db = await datenbank();
  await kundeMitAbo(db, KUNDE);
  await nummer(db, { id: "num_haengt", mandant: KUNDE, status: "provisioning" });
  const a = await instanzA(db);

  const { gekauft, provision } = kaufSpion();
  await stuendlicherAbgleich(a.bereiche, provision, logSpion().logger);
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

const bindungenAusFrueheremLaufBekannt = (a) => a.store.plattformBindungenNachladen();

test("7e: die HOLD-Eskalation sieht eine Nummer, deren Rueckgabe eine andere Instanz nach dem Start vorgemerkt hat", async () => {
  const db = await datenbank();
  await gehalteneNummerAnlegen(db);
  const a = await instanzA(db);
  await bindungenAusFrueheremLaufBekannt(a);

  await instanzBGibtNummerZurueck(db, KUNDE);

  const kandidaten = await a.bereiche.ausfall.holdKandidaten({ nowMs: NOW_MS, maxAgeMs: MAX_AGE_MS });
  assert.deepEqual(ids(kandidaten), ["num_hold"], "die am Plattform-Hold haengende Nummer des gekuendigten Kunden wird eskaliert");
});

const enthaeltLesefehler = (zeilen) => zeilen.some((zeile) => zeile.includes(LESEFEHLER));

test("7f: ist die Kundentabelle nicht lesbar, kauft der Nummern-Abgleich nichts und schreibt den Fehler ins Log", async () => {
  const db = await datenbank();
  await kundeMitAbo(db, KUNDE);
  const a = await instanzA(db);
  a.stand.tenantKaputt = true;

  const { gekauft, provision } = kaufSpion();
  const { zeilen, logger } = logSpion();
  await nummernAbgleich(a.bereiche, provision, logger);
  assert.deepEqual(gekauft, [], "kein Kauf nach einem alten Stand");
  assert.ok(enthaeltLesefehler(zeilen), `Log: ${JSON.stringify(zeilen)}`);
});

test("7f: ist die Kundentabelle nicht lesbar, setzt der stuendliche Abgleich keinen Kauf fort und schreibt den Fehler ins Log", async () => {
  const db = await datenbank();
  await kundeMitAbo(db, KUNDE);
  await nummer(db, { id: "num_haengt", mandant: KUNDE, status: "provisioning" });
  const a = await instanzA(db);
  a.stand.tenantKaputt = true;

  const { gekauft, provision } = kaufSpion();
  const { zeilen, logger } = logSpion();
  await stuendlicherAbgleich(a.bereiche, provision, logger);
  assert.deepEqual(gekauft, [], "kein Kauf nach einem alten Stand");
  assert.ok(enthaeltLesefehler(zeilen), `Log: ${JSON.stringify(zeilen)}`);
});

test("7f: ist die Kundentabelle nicht lesbar, tauscht der Nummerntausch nichts und schreibt den Fehler ins Log", async () => {
  const db = await datenbank();
  await tauschkandidatAnlegen(db);
  const a = await instanzA(db);
  a.stand.tenantKaputt = true;

  const anbieter = [];
  const numberProvisioning = () =>
    new Proxy({}, { get: (_ziel, name) => async () => { anbieter.push(String(name)); throw new Error("Anbieter darf nicht gerufen werden"); } });
  const { zeilen, logger } = logSpion();
  const ergebnis = await starteNummerntausch({
    store: a.store,
    config: { provisioning: { provisioningEnabled: true, maxNumbers: 100, maxNumbersPerTenant: 1 } },
    numberProvisioning,
    sipRegistrar: null,
    inboundTrunkSchreiber: null,
    logger,
  });
  assert.equal(ergebnis, undefined, "der Lauf bricht ab, statt nach einem alten Stand zu tauschen");
  assert.deepEqual(anbieter, [], "beim Anbieter wird nichts gesucht oder gekauft");
  assert.ok(enthaeltLesefehler(zeilen), `Log: ${JSON.stringify(zeilen)}`);
});

test("7f: ist die Kundentabelle nicht lesbar, meldet die HOLD-Eskalation nichts und schreibt den Fehler ins Betreiber-Log", async (t) => {
  const db = await datenbank();
  await gehalteneNummerAnlegen(db);
  await instanzBGibtNummerZurueck(db, KUNDE);
  const a = await instanzA(db);
  await bindungenAusFrueheremLaufBekannt(a);
  a.stand.tenantKaputt = true;

  const zeilen = [];
  t.mock.method(console, "error", (...teile) => zeilen.push(teile.join(" ")));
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
  assert.ok(enthaeltLesefehler(zeilen), `Log: ${JSON.stringify(zeilen)}`);
});

async function tenantAbfragenBei(kundenzahl) {
  const db = await datenbank();
  for (let nr = 0; nr < kundenzahl; nr += 1) await kundeMitAbo(db, `t_abo_zaehl_${String(nr).padStart(2, "0")}`);
  const a = await instanzA(db);
  a.stand.zaehlen = true;
  const ergebnis = await a.bereiche.nummernkauf.aktiveKundenOhneNummer();
  a.stand.zaehlen = false;
  return { abfragen: a.stand.tenantAbfragen, ergebnis };
}

test("7g: aktiveKundenOhneNummer liest die Kunden mit genau einer Abfrage, bei 1 wie bei 25 Kunden", async () => {
  const beiEinem = await tenantAbfragenBei(1);
  const beiVielen = await tenantAbfragenBei(VIELE_KUNDEN);
  assert.equal(beiVielen.ergebnis.length, VIELE_KUNDEN, "Positivkontrolle: alle 25 Kunden ohne Nummer werden gefunden");
  assert.equal(beiEinem.abfragen, 1, `Abfragen auf tenant bei 1 Kunde: ${beiEinem.abfragen}`);
  assert.equal(beiVielen.abfragen, 1, `Abfragen auf tenant bei 25 Kunden: ${beiVielen.abfragen}`);
});

const OHNE_ABO = "t_abo_db_ohne_abo";

async function mandantOhneAboAngaben(db, id) {
  await kontext(db, id);
  await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [id]);
}

test("7h: ein Mandant ohne jede Abo-Angabe in der Datenbank ist in keinem Nummernlauf Kandidat, der Kunde mit Abo daneben schon", async () => {
  const db = await datenbank();
  await mandantOhneAboAngaben(db, OHNE_ABO);
  await nummer(db, { id: "num_ohne_abo_haengt", mandant: OHNE_ABO, status: "provisioning" });
  await nummer(db, { id: "num_ohne_abo_de", mandant: OHNE_ABO, status: "active", e164: DEUTSCHE_NUMMER, anbieterId: "tel_ohne_abo", land: "DE" });
  await plattformBindung(db, DEUTSCHE_NUMMER);
  await kundeMitAbo(db, KUNDE);
  const a = await instanzA(db);
  await bindungenAusFrueheremLaufBekannt(a);

  assert.deepEqual(await a.bereiche.nummernkauf.aktiveKundenOhneNummer(), [KUNDE], "nur der Kunde mit laufendem Abo gilt als aktiver Kunde ohne Nummer");
  assert.deepEqual(await a.bereiche.nummernkauf.mandantenMitHaengenderNummer(), [], "der haengende Kauf des Mandanten ohne Abo wird nicht fortgesetzt");
  assert.deepEqual(ids(await a.bereiche.nummern.nummerntauschKandidaten()), [], "die Nummer des Mandanten ohne Abo wird nicht getauscht");
  assert.deepEqual(ids(await a.bereiche.ausfall.holdKandidaten({ nowMs: NOW_MS, maxAgeMs: MAX_AGE_MS })), [], "die Nummer des Mandanten ohne Abo wird nicht eskaliert");

  const { gekauft, provision } = kaufSpion();
  await nummernAbgleich(a.bereiche, provision, logSpion().logger);
  assert.deepEqual(gekauft, [KUNDE], "der Nummern-Abgleich kauft nur fuer den Kunden mit Abo");
});
