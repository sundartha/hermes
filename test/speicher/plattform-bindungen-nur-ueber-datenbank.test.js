import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store.js";
import { nummernFreigabe } from "../../src/nummern/eingang.ts";
import { platformAlertSender } from "../../src/anrufe/eingang.ts";
import { PLATFORM_NUMBER_PURPOSE } from "../../src/begriffe/nummern-vergabe.ts";
import { fakeProvisioner } from "../helpers.js";
import { makePgStore, makePgStoreMitSperre, makePgTestStore } from "../pg-helpers.js";
import { nummerEinfuegen } from "../helpers/nummern-in-datenbank.js";

const KUNDE = "t_bindung_db";
const FREMDER_KUNDE = "t_bindung_fremd";
const KUNDEN_NUMMER = "+4930555000771";
const ALTE_ABSENDER_NUMMER = "+15005550771";
const NEUE_ABSENDER_NUMMER = "+15005550772";
const ALARM = PLATFORM_NUMBER_PURPOSE.ALERT_SMS_SENDER;
const ANI = "ani_override";
const WARTEZEIT_MS = 2000;
const HALTE_FRIST_MS = 3_600_000;
const LANGE_GESPERRT = "2026-01-01T00:00:00.000Z";
const JETZT_MS = Date.parse("2026-06-01T00:00:00.000Z");

const BINDUNGEN_SQL = "SELECT id, e164, purpose, tenant_id, released_at IS NULL AS offen FROM platform_number_use ORDER BY e164, purpose";
const BINDUNG_SAEEN_SQL = `INSERT INTO platform_number_use (id, e164, purpose, provider, tenant_id) VALUES ($1, $2, $3, 'telnyx', $4)`;
const NUMMERNSTATUS_SQL = "SELECT status FROM number WHERE id = $1";
const MANDANT_IN_RUECKGABE_SQL = "UPDATE tenant SET number_release_pending = true, suspended_at = $2 WHERE id = $1";

const absender = (e164) => ({ purpose: ALARM, e164, provider: "telnyx", note: "Alarm-Absender" });

async function zweiInstanzen() {
  const { store: b, runner, db } = await makePgTestStore();
  const a = makePgStore(runner);
  await a.init();
  return { a, b, db, runner };
}

async function mitKundennummer({ status = "active" } = {}) {
  const instanzen = await zweiInstanzen();
  await instanzen.db.query("SELECT set_config('app.current_tenant', $1, false)", [KUNDE]);
  await instanzen.db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [KUNDE]);
  const nummer = { id: "num_bindung_db", tenantId: KUNDE, e164: KUNDEN_NUMMER, status, providerNumberId: "ext_bindung_db" };
  await nummerEinfuegen(instanzen.db, nummer);
  return { ...instanzen, nummer };
}

async function bindungenIn(db) {
  return (await db.query(BINDUNGEN_SQL)).rows.map((zeile) => ({ ...zeile }));
}

async function nummernStatus(db, id) {
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [KUNDE]);
  const { rows } = await db.query(NUMMERNSTATUS_SQL, [id]);
  return rows[0]?.status;
}

const offeneJeZweck = (bindungen, zweck) => bindungen.filter((bindung) => bindung.purpose === zweck && bindung.releasedAt === null);

function stilleAudit() {
  const eintraege = [];
  return { eintraege, record: async (eintrag) => eintraege.push(eintrag) };
}

const stillerLogger = () => ({ log() {}, warn() {}, error() {} });

async function loeschfreigabe(store, provisioner = fakeProvisioner()) {
  const audit = stilleAudit();
  const ergebnis = await nummernFreigabe
    .releaseTenantNumbersOnErase({ store, provisioner, audit, logger: stillerLogger(), tenantId: KUNDE })
    .catch((fehler) => ({ fehler }));
  const anbieterFreigaben = provisioner.log.filter((zeile) => zeile.startsWith("release:"));
  return { ergebnis, anbieterFreigaben, audit: audit.eintraege };
}

function mitFrist(versprechen, name) {
  const signal = AbortSignal.timeout(WARTEZEIT_MS);
  const frist = new Promise((_, ablehnen) => {
    signal.addEventListener("abort", () => ablehnen(new Error(`${name} wartet auf ein haengendes Schreiben der Schreibreihe`)), { once: true });
  });
  return Promise.race([versprechen, frist]);
}

test("Plattform-Bindungen: gleicht Instanz A den Alarm-Absender auf eine neue Nummer ab, liest Instanz B nur noch die neue Bindung als offen", async () => {
  const { a, b, db } = await zweiInstanzen();
  await db.query(BINDUNG_SAEEN_SQL, ["pnu_alarm_alt", ALTE_ABSENDER_NUMMER, ALARM, null]);

  const offenNachAbgleich = await a.plattformBindungenAbgleichen([absender(NEUE_ABSENDER_NUMMER)]);
  const gelesenAufB = await b.plattformBindungenLesen();

  assert.deepEqual(offeneJeZweck(offenNachAbgleich, ALARM).map((bindung) => bindung.e164), [NEUE_ABSENDER_NUMMER]);
  assert.deepEqual(offeneJeZweck(gelesenAufB, ALARM).map((bindung) => bindung.e164), [NEUE_ABSENDER_NUMMER]);
  assert.equal(gelesenAufB.some((bindung) => bindung.e164 === ALTE_ABSENDER_NUMMER), false, "die alte Absendernummer ist auf B nicht mehr offen gebunden");
  assert.deepEqual(
    (await bindungenIn(db)).map(({ e164, offen }) => [e164, offen]),
    [[ALTE_ABSENDER_NUMMER, false], [NEUE_ABSENDER_NUMMER, true]],
  );
});

test("Plattform-Bindungen: gleichen beide Instanzen denselben Absender ab, gibt es genau eine offene Bindung", async () => {
  const { a, b, db } = await zweiInstanzen();
  await a.plattformBindungenAbgleichen([absender(NEUE_ABSENDER_NUMMER)]);
  const offenAufB = await b.plattformBindungenAbgleichen([absender(NEUE_ABSENDER_NUMMER)]);
  assert.equal(offeneJeZweck(offenAufB, ALARM).length, 1);
  assert.deepEqual((await bindungenIn(db)).map(({ e164, offen }) => [e164, offen]), [[NEUE_ABSENDER_NUMMER, true]]);
});

test("Plattform-Bindungen: ein Abgleich ohne Nummer schliesst die offene Bindung des Zwecks und legt keine neue an", async () => {
  const { a, b, db } = await zweiInstanzen();
  await a.plattformBindungenAbgleichen([absender(NEUE_ABSENDER_NUMMER)]);
  await a.plattformBindungenAbgleichen([absender(null)]);
  assert.deepEqual(offeneJeZweck(await b.plattformBindungenLesen(), ALARM), []);
  assert.deepEqual((await bindungenIn(db)).map(({ offen }) => offen), [false]);
});

test("Plattform-Bindungen: Instanz B schliesst nur die eigenen Bindungen der Nummer, die fremde bleibt offen, und kann die eigenen wieder oeffnen", async () => {
  const { a, b, db } = await zweiInstanzen();
  await db.query(BINDUNG_SAEEN_SQL, ["pnu_eigen", KUNDEN_NUMMER, ANI, KUNDE]);
  await db.query(BINDUNG_SAEEN_SQL, ["pnu_fremd", KUNDEN_NUMMER, "outbound_ani", null]);

  const geschlossen = await b.eigenePlattformBindungenSchliessen({ e164: KUNDEN_NUMMER, tenantId: KUNDE });

  assert.deepEqual(geschlossen.map((bindung) => bindung.id), ["pnu_eigen"]);
  assert.notEqual(geschlossen[0].releasedAt, null);
  assert.deepEqual((await a.plattformBindungenLesen()).map((bindung) => bindung.id), ["pnu_fremd"]);
  await b.plattformBindungenWiederOeffnen(["pnu_eigen"]);
  assert.deepEqual((await a.plattformBindungenLesen()).map((bindung) => bindung.id).sort(), ["pnu_eigen", "pnu_fremd"]);
});

test("Freigabe: ist die Kundennummer auf Instanz A als Plattform-Absender gebunden, gibt Instanz B sie bei der Loeschung nicht frei", async () => {
  const { a, b, db, nummer } = await mitKundennummer();
  await a.plattformBindungenAbgleichen([absender(KUNDEN_NUMMER)]);

  const { ergebnis, anbieterFreigaben, audit } = await loeschfreigabe(b);

  assert.deepEqual(ergebnis, { released: 0, aborted: 1 });
  assert.deepEqual(anbieterFreigaben, [], "kein Loeschen beim Anbieter");
  assert.equal(await nummernStatus(db, nummer.id), "active");
  assert.ok(audit.some((eintrag) => eintrag.action === "did_release_aborted" && eintrag.detail.includes("grund=platform_number_in_use")), JSON.stringify(audit));
});

test("Freigabe: ist die Kundennummer auf Instanz A fuer einen anderen Kunden gebunden, gibt Instanz B sie bei der Loeschung nicht frei", async () => {
  const { a, b, db, nummer } = await mitKundennummer();
  await a.plattformBindungenAbgleichen([{ purpose: ANI, e164: KUNDEN_NUMMER, provider: "telnyx", tenantId: FREMDER_KUNDE }]);

  const { ergebnis, anbieterFreigaben } = await loeschfreigabe(b);

  assert.deepEqual(ergebnis, { released: 0, aborted: 1 });
  assert.deepEqual(anbieterFreigaben, []);
  assert.equal(await nummernStatus(db, nummer.id), "active");
});

test("Freigabe: eine fehlgeschlagene Nummer, die Instanz A als Plattform-Absender gebunden hat, gibt Instanz B nicht frei, der Fehler kommt beim Aufrufer an", async () => {
  const { a, b, db, nummer } = await mitKundennummer({ status: "failed" });
  await a.plattformBindungenAbgleichen([absender(KUNDEN_NUMMER)]);

  await assert.rejects(nummernFreigabe.gebeFehlgeschlageneNummernFrei(b, KUNDE), /platform_number_in_use/);
  assert.equal(await nummernStatus(db, nummer.id), "failed");
});

test("Freigabe: sind die Bindungen nicht lesbar, gibt Instanz B weder bei der Loeschung noch eine fehlgeschlagene Nummer frei", async () => {
  const geloescht = await mitKundennummer();
  geloescht.b.plattformBindungenLesen = async () => {
    throw new Error("Bindungen nicht lesbar");
  };
  const { ergebnis, anbieterFreigaben } = await loeschfreigabe(geloescht.b);
  assert.notDeepEqual(ergebnis, { released: 1, aborted: 0 });
  assert.deepEqual(anbieterFreigaben, [], "ohne lesbare Bindungen kein Loeschen beim Anbieter");
  assert.equal(await nummernStatus(geloescht.db, geloescht.nummer.id), "active");

  const fehlgeschlagen = await mitKundennummer({ status: "failed" });
  fehlgeschlagen.b.plattformBindungenLesen = async () => {
    throw new Error("Bindungen nicht lesbar");
  };
  await assert.rejects(nummernFreigabe.gebeFehlgeschlageneNummernFrei(fehlgeschlagen.b, KUNDE), /Bindungen nicht lesbar/);
  assert.equal(await nummernStatus(fehlgeschlagen.db, fehlgeschlagen.nummer.id), "failed");
});

test("Freigabe: gibt Instanz A die Nummer frei, waehrend Instanz B noch auf den Anbieter wartet, meldet auch B die Freigabe als gelungen", async () => {
  const { b, db, runner, nummer } = await mitKundennummer();
  const a = makePgStoreMitSperre(runner);
  await a.init();
  let vonA;
  const anbieterFuerB = fakeProvisioner({
    releaseNumber: async () => {
      vonA = await loeschfreigabe(a);
    },
  });

  const vonB = await loeschfreigabe(b, anbieterFuerB);

  assert.deepEqual(vonA?.ergebnis, { released: 1, aborted: 0 }, "Vorbedingung: A hat die Nummer freigegeben, bevor B sie austraegt");
  assert.deepEqual(vonB.ergebnis, { released: 1, aborted: 0 }, "die Nummer ist frei, also darf B keinen Abbruch melden");
  assert.deepEqual(vonB.audit.map((eintrag) => eintrag.action), ["did_released"]);
  assert.equal(await nummernStatus(db, nummer.id), "released");
});

test("Halte-Eskalation: eine Bindung, die Instanz A setzt und wieder loest, sieht Instanz B ohne Neustart", async () => {
  const { a, b, db, nummer } = await mitKundennummer();
  await db.query(MANDANT_IN_RUECKGABE_SQL, [KUNDE, LANGE_GESPERRT]);
  const kandidaten = async () =>
    (await speicherBereiche(b).ausfall.holdKandidaten({ nowMs: JETZT_MS, maxAgeMs: HALTE_FRIST_MS })).map((eintrag) => eintrag.id);

  await a.plattformBindungenAbgleichen([{ purpose: "outbound_ani", e164: KUNDEN_NUMMER, provider: "telnyx" }]);
  assert.deepEqual(await kandidaten(), [nummer.id]);
  await a.plattformBindungenAbgleichen([{ purpose: "outbound_ani", e164: null, provider: "telnyx" }]);
  assert.deepEqual(await kandidaten(), []);
});

test("Alarm-Absender: Instanz B nimmt die Nummer, die Instanz A zuletzt als Alarm-Absender gebunden hat", async () => {
  const { a, b } = await zweiInstanzen();
  await a.plattformBindungenAbgleichen([absender(ALTE_ABSENDER_NUMMER)]);
  await a.plattformBindungenAbgleichen([absender(NEUE_ABSENDER_NUMMER)]);
  assert.deepEqual(await platformAlertSender(b), { provider: "telnyx", e164: NEUE_ABSENDER_NUMMER });
});

test("Alarm-Absender: sind die Bindungen nicht lesbar, gibt es keinen geratenen Absender", async () => {
  const { a, b } = await zweiInstanzen();
  await a.plattformBindungenAbgleichen([absender(NEUE_ABSENDER_NUMMER)]);
  b.plattformBindungenLesen = async () => {
    throw new Error("Bindungen nicht lesbar");
  };
  await assert.rejects(Promise.resolve().then(() => platformAlertSender(b)), /Bindungen nicht lesbar/);
});

test("Plattform-Bindungen: der Speicher fuehrt keine Kopie, weder nach dem Laden noch nach einem Neustart", async () => {
  const { a, runner } = await zweiInstanzen();
  await a.plattformBindungenAbgleichen([absender(NEUE_ABSENDER_NUMMER)]);
  assert.equal(a.load().platformNumberUse, undefined);
  const neu = makePgStore(runner);
  await neu.init();
  assert.equal(neu.load().platformNumberUse, undefined);
  assert.deepEqual(offeneJeZweck(await neu.plattformBindungenLesen(), ALARM).map((bindung) => bindung.e164), [NEUE_ABSENDER_NUMMER]);
});

test("Plattform-Bindungen: haengt ein Schreiben in der Schreibreihe, werden Bindungen trotzdem sofort abgeglichen, gelesen und geschlossen", async () => {
  const { db } = await makePgTestStore();
  let freigeben;
  const anrufAnlegenHaelt = new Promise((weiter) => {
    freigeben = weiter;
  });
  const runner = {
    withClient: (arbeit) =>
      arbeit({
        query: async (text, werte) => {
          if (/INSERT\s+INTO\s+call\b/i.test(text)) await anrufAnlegenHaelt;
          return db.query(text, werte);
        },
        exec: (sql) => db.exec(sql),
      }),
  };
  const speicher = makePgStore(runner);
  await speicher.init();
  const call = speicher.createCall({ direction: "outbound", from: "+49", to: "+4915112345678", tenantId: KUNDE });
  const haengend = speicher.persistCall(call.id).catch(() => {});
  try {
    await mitFrist(speicher.plattformBindungenAbgleichen([absender(NEUE_ABSENDER_NUMMER)]), "plattformBindungenAbgleichen");
    assert.equal((await mitFrist(speicher.plattformBindungenLesen(), "plattformBindungenLesen")).length, 1);
    await mitFrist(speicher.eigenePlattformBindungenSchliessen({ e164: NEUE_ABSENDER_NUMMER, tenantId: KUNDE }), "eigenePlattformBindungenSchliessen");
  } finally {
    freigeben();
    await haengend;
  }
});
